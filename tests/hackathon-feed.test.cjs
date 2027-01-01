const fs=require('fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const js=fs.readFileSync(require('node:path').join(__dirname,'..','index.html'),'utf8');
const seed = Array.from({length:10}, (_,i)=>({
  name:"Student's demo <"+i+">", start:'2027-01-09T00:00:00Z',end:'2027-01-10T00:00:00Z',
  website:'https://demo.devfolio.co/',guide:'Try <demo> '+i,
  closes:i===0 ? undefined : i<=3 ? '2027-01-01T00:00:00Z' : '2027-01-05T00:00:00Z'
}));
const nodes={},document={addEventListener(){},getElementById(id){return nodes[id]??={style:{},replaceChildren(){},value:''}}};
const ctx={setTimeout(){},setInterval(){},clearTimeout(){},URL,AbortController,document,window:{addEventListener(){},scrollTo(){}},playAudio(){},allTeams:()=>[],fetch:async url=>({ok:true,json:async()=>url.includes('github')?seed:[]}),assert,seed,nodes};
vm.runInNewContext(js.slice(js.indexOf('function esc(value)'),js.indexOf('const TEAMS_DATA = [',js.indexOf('function esc(value)')))+`
Date.now=()=>Date.parse('2027-01-02T01:00:00Z');
(async()=>{
await refreshEvents();
let events=getCombinedHackathons();assert.equal(events.length,10);
assert.equal(events.filter(e=>e.regStatus==='closed').length,3);
assert.equal(events.filter(e=>e.regStatus==='check deadline').length,1);
for(let ev of events){openHackathon(ev.id);assert(nodes['hackathon-dossier-content'].innerHTML.includes(esc(ev.guide)))}
assert(!listing({...seed[0],website:'https://devfolio.co.evil.com/'},'Devfolio'));
external.set('dupes',[events[0]]);assert.equal(getCombinedHackathons().length,10);
fetch=async()=>{throw Error('offline')};await refreshEvents();assert.equal(getCombinedHackathons().length,10);
assert(nodes['feed-status'].textContent.includes('Could not refresh'));
Date.now=()=>Date.parse('2027-03-01');assert.equal(getCombinedHackathons().length,0);
})()`,ctx).then(()=>console.log('PASS')).catch(e=>{console.error(e);process.exitCode=1})