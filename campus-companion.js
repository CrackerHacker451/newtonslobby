import { onIdTokenChanged } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import { collection, doc, getFirestore, limit, onSnapshot, query, where } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { firebaseServices } from './firebase-services.js';
import { decryptChatText } from './campus-chat.js';

const byId = id => document.getElementById(id);
const status = byId('companion-status');
const profile = byId('companion-profile');
const clubStatus = byId('companion-club-status');
const clubList = byId('companion-clubs');
let disposeProfile, disposeClubs, disposeAuth, disposeChats;
const chats = byId('companion-chats');
const chatStatus = byId('companion-chat-status');
const wallet = byId('companion-wallet'), walletStatus = byId('companion-wallet-status');
let activeUid = null, generation = 0, starting = false;

function clear() {
  generation++;
  disposeProfile?.(); disposeClubs?.();
  disposeChats?.();
  disposeProfile = disposeClubs = disposeChats = undefined;
  chats.replaceChildren();
  wallet.hidden = true;
  byId('companion-balance').textContent = '';
  walletStatus.textContent = 'Sign in to view your balance.';
  chatStatus.textContent = 'Sign in to view conversations.';
  activeUid = null;
  profile.hidden = true;
  byId('companion-name').textContent = '';
  byId('companion-profile-detail').textContent = '';
  clubList.replaceChildren();
}
function textNode(tag, value) {
  const node = document.createElement(tag);
  node.textContent = typeof value === 'string' ? value : '';
  return node;
}
function showClubs(snapshot) {
  const nodes = snapshot.docs.map(item => {
    const d = item.data();
    const card = document.createElement('article');
    card.className = 'companion-club';
    card.append(textNode('h4', d.name || 'Campus club'),
      textNode('p', [d.category, d.campus].filter(v => typeof v === 'string' && v).join(' · ')),
      textNode('p', typeof d.description === 'string' ? d.description.slice(0, 220) : ''));
    return card;
  });
  clubList.replaceChildren(...nodes);
  clubStatus.textContent = snapshot.metadata.fromCache ? 'Cached club results; reconnect to refresh.'
    : nodes.length === 100 ? 'Showing up to 100 active clubs.' : nodes.length ? nodes.length + ' active clubs' : 'No active clubs yet.';
}
async function renderChats(user, snap, current) {
  if (!current()) return;
  if (snap.metadata.fromCache) {
    chats.replaceChildren(); chatStatus.textContent = 'Waiting for server-confirmed conversations…'; return;
  }
  const validDocs = snap.docs.filter(item => /^[A-Za-z0-9_-]{1,128}$/.test(item.id));
  const nodes = await Promise.all(validDocs.map(async item => {
    const d = item.data(), row = document.createElement('article'), content = document.createElement('div');
    row.className = 'companion-list-row';
    const group = d.isGroup === true;
    const unread = d.unreadCounts?.[user.uid];
    const lastPreview = typeof d.lastMessage === 'string' && d.lastMessage
      ? await decryptChatText(d.lastMessage, item.id)
      : 'Open web chat to read and reply';
    const subtitle = Number.isSafeInteger(unread) && unread > 0
      ? `${unread} unread · ${lastPreview}`
      : lastPreview;
    content.append(
      textNode('strong', group && typeof d.groupName === 'string' && d.groupName ? d.groupName.slice(0, 100) : group ? 'Group conversation' : 'Direct conversation'),
      textNode('p', subtitle.slice(0, 120))
    );
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dashboard-btn dashboard-btn-primary';
    btn.textContent = 'Open chat';
    btn.addEventListener('click', () => window.openCampusChat?.(item.id));
    row.append(content, btn);
    return row;
  }));
  if (!current()) return;
  chats.replaceChildren(...nodes);
  chatStatus.textContent = nodes.length ? 'Showing up to 30 of your conversations.' : 'No conversations found.';
}
function watch(db, user) {
  clear();
  if (!user || user.isAnonymous) {
    status.textContent = 'Sign in with your Newton’s Lobby account to see your Android profile and campus clubs.';
    clubStatus.textContent = 'Sign in to discover clubs.';
    return;
  }
  activeUid = user.uid;
  const version = generation;
  const current = () => activeUid === user.uid && generation === version;
  status.textContent = 'Loading your shared profile…';
  clubStatus.textContent = 'Loading active clubs…';
  walletStatus.textContent = 'Loading balance…';
  chatStatus.textContent = 'Loading conversations…';
  disposeChats = onSnapshot(query(collection(db,'chats'),where('participants','array-contains',user.uid),limit(30)),
    {includeMetadataChanges:true}, snap => renderChats(user,snap,current), () => {
      if (current()) { chats.replaceChildren(); chatStatus.textContent = 'Conversation list unavailable.'; }
    });
  disposeProfile = onSnapshot(doc(db, 'users', user.uid), {includeMetadataChanges:true}, snap => {
    if (!current()) return;
    if (!snap.exists()) {
      profile.hidden = true;
      wallet.hidden = true;
      walletStatus.textContent = 'Balance unavailable until campus profile is created.';
      status.textContent = snap.metadata.fromCache ? 'Waiting for a server connection…'
        : 'Account connected. Complete your campus profile in the Android app.';
      return;
    }
    const d = snap.data();
    if (snap.metadata.fromCache) {
      profile.hidden = true; wallet.hidden = true;
      walletStatus.textContent = 'Waiting for a server-confirmed balance…';
      status.textContent = 'Waiting for a server-confirmed profile…';
      return;
    }
    if (Number.isSafeInteger(d.uniCoins) && d.uniCoins >= 0) {
      byId('companion-balance').textContent = d.uniCoins.toLocaleString('en-IN');
      wallet.hidden = false; walletStatus.textContent = 'Current recorded app balance.';
    } else {
      wallet.hidden = true; walletStatus.textContent = 'Balance unavailable.';
    }
    byId('companion-name').textContent = typeof d.name === 'string' && d.name ? d.name : user.displayName || 'Campus student';
    byId('companion-profile-detail').textContent = [
      typeof d.username === 'string' && d.username ? '@' + d.username : '',
      typeof d.collegeName === 'string' ? d.collegeName : '',
      typeof d.branch === 'string' ? d.branch : ''
    ].filter(Boolean).join(' · ');
    profile.hidden = false;
    status.textContent = snap.metadata.fromCache ? 'Showing cached profile; reconnect to sync.' : 'Connected to your Android campus profile.';
  }, () => {
    if (!current()) return;
    profile.hidden = true; wallet.hidden = true;
    walletStatus.textContent = 'Balance unavailable.';
    status.textContent = 'Profile unavailable. Check your account or connection.';
  });
  disposeClubs = onSnapshot(query(collection(db,'clubs'), where('status','==','active'), limit(100)),
    {includeMetadataChanges:true}, snap => { if (current()) showClubs(snap); }, () => {
      if (!current()) return;
      clubList.replaceChildren();
      clubStatus.textContent = 'Club discovery unavailable. Try refreshing.';
    });
}
async function start() {
  if (starting) return;
  starting = true;
  try {
    const {app, auth} = await firebaseServices();
    const db = getFirestore(app);
    disposeAuth?.();
    disposeAuth = onIdTokenChanged(auth, user => watch(db, user));
  } catch {
    clear();
    status.textContent = 'Campus connection unavailable. Use newtonslobby.com and try again.';
    clubStatus.textContent = '';
  } finally { starting = false; }
}
byId('companion-refresh').addEventListener('click', start);
start();
