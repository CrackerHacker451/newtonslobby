// Run with: node --test tests/speedlink.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const script = html.slice(html.indexOf('    let localStream = null;'), html.indexOf('    function renderFloatingReaction('));
const track = kind => ({ kind, id: kind + Math.random(), enabled: true, readyState: 'live', muted: false });
class Stream {
  constructor(tracks = []) { this.tracks = tracks; }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter(t => t.kind === 'audio'); }
  getVideoTracks() { return this.tracks.filter(t => t.kind === 'video'); }
  addTrack(t) { this.tracks.push(t); }
}
class Peer {
  constructor() { this.transceivers = []; this.connectionState = 'new'; }
  addTransceiver(kind, {direction}) {
    const sender = {track:null, async replaceTrack(t) { this.track = t; }};
    const t = {mid:null, direction, sender, receiver:{track:track(kind)}};
    this.transceivers.push(t);
    return t;
  }
  getTransceivers() { return this.transceivers; }
  async createOffer() { return {type:'offer', sdp:'fake'}; }
  async setLocalDescription(desc) {
    if (desc.type === 'offer') this.transceivers.forEach((t,i) => t.mid = String(i));
    this.localDescription = desc;
  }
  async setRemoteDescription(desc) {
    this.remoteDescription = this.currentRemoteDescription = desc;
    if (desc.type === 'offer') {
      // An answerer must use the offer-associated transceivers, not its
      // unassociated addTransceiver() senders.
      for (const kind of ['audio','video']) {
        const t = this.addTransceiver(kind,{direction:'recvonly'});
        t.mid = String(this.transceivers.length - 1);
      }
    }
  }
  async createAnswer() {
    assert.equal(this.transceivers.length, 2, 'no unassociated local m-lines');
    assert.ok(this.transceivers.every(t => t.mid !== null && t.direction === 'sendrecv'));
    return {type:'answer',sdp:'fake'};
  }
  async addIceCandidate() {}
  close() {}
}
function setup() {
  const video = {style:{},srcObject:null,videoWidth:0,paused:true,readyState:0,async play() { this.paused=false; }};
  const fallback = {style:{}};
  const play = {style:{},hidden:true};
  const badge = {};
  const elements = {'remote-video':video,'remote-fallback':fallback,'btn-speed-play-remote':play,'remote-status-badge':badge};
  const updates = [];
  let signal;
  const ctx = vm.createContext({
    console, MediaStream:Stream, RTCPeerConnection:Peer, RTCSessionDescription:class {constructor(d){Object.assign(this,d)}},
    RTCIceCandidate:class {}, sessionStorage:{getItem:()=> 'test-tab'}, getActiveUser:()=>({uid:'test'}),
    document:{getElementById:id=>elements[id]??null,querySelectorAll:()=>[]},
    window:{addEventListener(){}}, esc:s=>s, showToast(){},
    campus:{speedlink:{
      watchCandidates:()=>()=>{}, watchChats:()=>()=>{}, watchReactions:()=>()=>{},
      watchCall:(_id,cb)=>{signal=cb;return ()=>{};},
      updateCall:async (_id,patch)=>{updates.push(patch);},
      upsertQueuePeer:async()=>{}
    }}
  });
  vm.runInContext(script,ctx);
  const ev = code => vm.runInContext(code,ctx);
  ev("localStream = new MediaStream([{kind:'audio',id:'mic',enabled:true,readyState:'live'},{kind:'video',id:'cam',enabled:true,readyState:'live'}])");
  return {ev,video,fallback,play,badge,updates,signal:(data)=>signal(data)};
}
test('answerer waits for offer, attaches both tracks to negotiated transceivers', async()=>{
  const s=setup();
  await s.ev("startWebRTCCall('call','callee',{name:'Peer'})");
  assert.equal(s.ev('peerConnection.getTransceivers().length'),0);
  await s.signal({status:'active',offer:{type:'offer',sdp:'fake'},callerVideo:true});
  assert.equal(s.ev('peerConnection.getTransceivers().length'),2);
  assert.equal(s.ev('videoSender.track.id'),'cam');
  assert.equal(s.ev('audioSender.track.id'),'mic');
  assert.ok(s.updates.some(u=>u.answer?.type==='answer'));
  assert.equal(s.ev('speedState'),'connecting');
  s.ev("peerConnection.connectionState='connected'; peerConnection.onconnectionstatechange()");
  assert.equal(s.ev('speedState'),'connected');
});
test('caller attaches both tracks before offer and remains connecting until transport connects',async()=>{
  const s=setup();
  await s.ev("startWebRTCCall('call','caller',{name:'Peer'})");
  assert.equal(s.ev('peerConnection.getTransceivers().length'),2);
  assert.equal(s.ev('videoSender.track.id'),'cam');
  assert.ok(s.updates.some(u=>u.offer?.type==='offer'));
  await s.signal({status:'active',answer:{type:'answer',sdp:'fake'},calleeVideo:true});
  assert.equal(s.ev('speedState'),'connecting');
  s.ev("peerConnection.connectionState='connected'; peerConnection.onconnectionstatechange()");
  assert.equal(s.ev('speedState'),'connected');
  assert.equal(s.video.style.opacity,'0');
  assert.match(s.badge.innerHTML,/Video pending/);
});
test('remote tile never claims live until frames play; retry on autoplay rejection',async()=>{
  const s=setup();
  await s.ev("startWebRTCCall('call','caller',{name:'Peer'})");
  await s.signal({status:'active',answer:{type:'answer',sdp:'fake'},calleeVideo:true});
  s.ev("peerConnection.connectionState='connected'; peerConnection.onconnectionstatechange()");
  s.video.play = async()=>{throw Object.assign(new Error('blocked'),{name:'NotAllowedError'})};
  s.ev("peerConnection.ontrack({track:{kind:'video',id:'remote',readyState:'live',muted:false}})");
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(s.play.hidden,false);
  assert.equal(s.fallback.style.display,'flex');
  s.video.play=async()=>{s.video.paused=false;s.video.videoWidth=320;s.video.readyState=2;s.video.onplaying()};
  await s.ev('playRemoteSpeedVideo()');
  assert.equal(s.play.hidden,true);
  assert.equal(s.video.style.opacity,'1');
  assert.match(s.badge.innerHTML,/Live/);
  await s.signal({status:'active',calleeVideo:false});
  assert.equal(s.video.style.opacity,'0');
  assert.match(s.badge.innerHTML,/Camera off/);
  s.ev('teardownPeerConnection()');
  assert.equal(s.video.srcObject,null);
});
test('camera off can be enabled later on the answerer without new media lines',async()=>{
  const s=setup();
  s.ev("localStream.getVideoTracks()[0].enabled=false");
  await s.ev("startWebRTCCall('call','callee',{name:'Peer'})");
  await s.signal({status:'active',offer:{type:'offer',sdp:'fake'},callerVideo:true});
  assert.equal(s.ev('videoSender.track'),null);
  s.ev("localStream.getVideoTracks()[0].enabled=true");
  await s.ev('syncWebRTCTracks()');
  assert.equal(s.ev('videoSender.track.id'),'cam');
  assert.equal(s.ev('peerConnection.getTransceivers().length'),2);
  assert.ok(s.updates.some(u=>u.calleeVideo===true));
});
