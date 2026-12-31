import { onIdTokenChanged } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import {
  collection, deleteDoc, doc, getDoc, getDocs, getFirestore, increment, limit, limitToLast,
  onSnapshot, orderBy, query, serverTimestamp, setDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { firebaseServices } from './firebase-services.js';

const MASTER_SEED = 'U1N_PRO_SECURE_ENCRYPTION_KEY_2024';
const byId = id => document.getElementById(id);

const LOBBY_CHANNELS = [
  { id: 'general', title: 'general', subtitle: 'Open campus chat · Live with all builders', kind: 'lobby' },
  { id: 'hackathons', title: 'hackathons', subtitle: 'Find teammates, share ideas & pitch decks', kind: 'lobby' },
  { id: 'coding-help', title: 'coding-help', subtitle: 'Python, Web, Android & algorithms Q&A', kind: 'lobby' },
  { id: 'team-finder', title: 'team-finder', subtitle: 'Introduce yourself & join open squads', kind: 'lobby' }
];

const keyCache = new Map();
const userCache = new Map();

function buildSeedBytes(chatId) {
  const padded = (MASTER_SEED + String(chatId || '')).padEnd(32, '0').slice(0, 32);
  return new TextEncoder().encode(padded);
}

async function getAesKey(chatId) {
  const cacheKey = String(chatId || '');
  if (keyCache.has(cacheKey)) return keyCache.get(cacheKey);
  const promise = crypto.subtle.importKey(
    'raw',
    buildSeedBytes(cacheKey),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
  keyCache.set(cacheKey, promise);
  return promise;
}

export async function decryptChatText(rawText, chatId) {
  if (typeof rawText !== 'string' || !rawText) return '';
  const cleaned = rawText.replace(/\s+/g, '');
  if (cleaned.length < 36 || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    return rawText;
  }
  try {
    const bin = atob(cleaned);
    if (bin.length <= 28) return rawText;
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const iv = bytes.subarray(0, 12);
    const ciphertext = bytes.subarray(12);
    const key = await getAesKey(chatId);
    const plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return new TextDecoder().decode(plainBuf);
  } catch {
    return rawText;
  }
}

export async function encryptChatText(plainText, chatId) {
  try {
    const key = await getAesKey(chatId);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(String(plainText));
    const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
    const cipherBytes = new Uint8Array(cipherBuf);
    const combined = new Uint8Array(12 + cipherBytes.length);
    combined.set(iv, 0);
    combined.set(cipherBytes, 12);
    let bin = '';
    for (let i = 0; i < combined.length; i++) bin += String.fromCharCode(combined[i]);
    return btoa(bin);
  } catch {
    return String(plainText);
  }
}

function getDmChatId(uid1, uid2) {
  return uid1 < uid2 ? `${uid1}_${uid2}` : `${uid2}_${uid1}`;
}

function safeHttpsUrl(url) {
  if (typeof url !== 'string') return '';
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : '';
  } catch {
    return '';
  }
}

function formatTime(ts, fallbackMs) {
  const date = ts?.toDate ? ts.toDate() : (typeof ts === 'number' ? new Date(ts) : (fallbackMs ? new Date(fallbackMs) : null));
  if (!date || Number.isNaN(date.getTime())) return 'Just now';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function toMs(ts, fallbackMs = 0) {
  if (ts?.toMillis) return ts.toMillis();
  if (typeof ts === 'number') return ts;
  return fallbackMs || 0;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

let db = null;
let auth = null;
let currentUser = null;
let currentProfileName = '';
let stopAuth = null;
let stopRooms = null;
let stopSquads = null;
let stopMessages = null;
let dmRooms = [];
let squadRooms = [];
let activeRoom = null;
let pendingRoomId = null;
let replyDraft = null;
let pickerOpen = false;
let directoryUsers = [];

function isSignedInUser() {
  return Boolean(currentUser && !currentUser.isAnonymous);
}

function getSenderDisplayName() {
  return currentProfileName
    || currentUser?.displayName
    || currentUser?.email?.split('@')[0]
    || 'Campus Guest';
}

function getAllRooms() {
  return [...LOBBY_CHANNELS, ...dmRooms, ...squadRooms];
}

async function resolveUserInfo(uid) {
  if (!uid || !db) return null;
  if (userCache.has(uid)) return userCache.get(uid);
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    const data = snap.exists() ? snap.data() : null;
    const info = data ? {
      uid,
      name: data.name || data.displayName || data.username || 'Campus Builder',
      username: data.username || '',
      college: data.collegeName || '',
      avatarUrl: safeHttpsUrl(data.profileImageUrl || ''),
      isOnline: Boolean(data.isOnline)
    } : { uid, name: 'Campus Builder', username: '', college: '', avatarUrl: '', isOnline: false };
    userCache.set(uid, info);
    return info;
  } catch {
    return { uid, name: 'Campus Builder', username: '', college: '', avatarUrl: '', isOnline: false };
  }
}

function updateRoomHeader() {
  const titleEl = byId('discord-room-title');
  const metaEl = byId('discord-room-meta');
  const iconEl = byId('discord-room-icon');
  const input = byId('discord-msg-input');
  const sendBtn = byId('discord-send-btn');

  const openAppEl = byId('discord-open-app-link');

  if (!activeRoom) {
    if (iconEl) iconEl.textContent = '#';
    if (titleEl) titleEl.textContent = 'Select a channel';
    if (metaEl) metaEl.textContent = 'Pick a campus channel, DM, or team room.';
    if (openAppEl) openAppEl.href = 'newtonslobby://campus/messages';
    if (input) { input.disabled = true; input.placeholder = 'Select a channel…'; }
    if (sendBtn) sendBtn.disabled = true;
    return;
  }

  const safeId = /^[A-Za-z0-9_-]{1,128}$/.test(activeRoom.id || '') ? encodeURIComponent(activeRoom.id) : '';
  if (openAppEl) {
    openAppEl.href = activeRoom.kind === 'squad' && safeId
      ? `newtonslobby://campus/team/${safeId}`
      : activeRoom.kind === 'dm' && safeId
        ? `newtonslobby://campus/chat/${safeId}`
        : 'newtonslobby://campus/messages';
  }

  const isHash = activeRoom.kind === 'lobby' || activeRoom.kind === 'squad' || activeRoom.isGroup;
  if (iconEl) iconEl.textContent = isHash ? '#' : '@';
  if (titleEl) titleEl.textContent = activeRoom.title || 'Conversation';
  if (metaEl) {
    if (activeRoom.kind === 'lobby') {
      metaEl.textContent = isSignedInUser()
        ? (activeRoom.subtitle || 'Public campus Discord channel')
        : 'Sign in with your verified campus account to view and post';
    } else if (activeRoom.kind === 'squad') {
      metaEl.textContent = 'Team Squad Channel · Synced with Android & Teams';
    } else if (activeRoom.isGroup) {
      metaEl.textContent = `Group Chat · ${(activeRoom.participants?.length || 1)} members`;
    } else {
      metaEl.textContent = activeRoom.subtitle || 'Direct Message · Synced with Android app';
    }
  }
  const signedIn = isSignedInUser();
  if (input) {
    input.disabled = !signedIn;
    input.placeholder = signedIn
      ? `Message ${isHash ? '#' : '@'}${activeRoom.title || 'chat'}…`
      : 'Sign in to send messages…';
  }
  if (sendBtn) sendBtn.disabled = !signedIn;
}

function renderReplyBanner() {
  const bar = byId('discord-reply-bar');
  const textEl = byId('discord-reply-preview');
  if (!bar || !textEl) return;
  if (!replyDraft) {
    bar.hidden = true;
    textEl.textContent = '';
    return;
  }
  bar.hidden = false;
  textEl.textContent = `Replying to ${replyDraft.senderName}: ${replyDraft.text.slice(0, 90)}`;
}

function buildChannelButton(room) {
  const btn = document.createElement('button');
  btn.type = 'button';
  const isActive = activeRoom?.id === room.id && activeRoom?.kind === room.kind;
  btn.className = 'discord-channel-btn' + (isActive ? ' active' : '');

  const isHash = room.kind === 'lobby' || room.kind === 'squad' || room.isGroup;
  const badge = el('span', 'discord-channel-glyph', isHash ? '#' : (room.title || 'C').slice(0, 1).toUpperCase());
  const copy = el('span', 'discord-channel-copy');
  const topRow = el('span', 'discord-channel-top');
  topRow.append(el('span', 'discord-channel-name', room.title || 'Conversation'));
  if (room.unread > 0) {
    topRow.append(el('span', 'discord-unread-pill', String(room.unread)));
  }
  copy.append(topRow, el('span', 'discord-channel-sub', room.preview || room.subtitle || 'Open chat'));
  btn.append(badge, copy);

  btn.addEventListener('click', () => {
    selectChatRoom(room);
    byId('discord-chat-shell')?.classList.remove('mobile-channels-open');
  });
  return btn;
}

function renderSidebar() {
  const lobbyListEl = byId('discord-lobby-list');
  const dmListEl = byId('discord-dm-list');
  const squadListEl = byId('discord-squad-list');
  const newDmBtn = byId('discord-new-dm-btn');
  const q = (byId('discord-channel-search')?.value || '').trim().toLowerCase();

  if (newDmBtn) {
    newDmBtn.hidden = !isSignedInUser();
  }

  const filterMatch = r => !q || (r.title || '').toLowerCase().includes(q) || (r.preview || '').toLowerCase().includes(q) || (r.subtitle || '').toLowerCase().includes(q);

  if (lobbyListEl) {
    lobbyListEl.replaceChildren();
    const filteredLobby = LOBBY_CHANNELS.filter(filterMatch);
    filteredLobby.forEach(r => lobbyListEl.append(buildChannelButton(r)));
  }

  if (dmListEl) {
    dmListEl.replaceChildren();
    if (!isSignedInUser()) {
      const signInBtn = document.createElement('button');
      signInBtn.type = 'button';
      signInBtn.className = 'discord-picker-user';
      signInBtn.append(el('strong', '', 'Sign in for private DMs'), el('span', '', 'Connect Google or email to sync Android chats'));
      signInBtn.addEventListener('click', () => window.openAuthModal?.('signin'));
      dmListEl.append(signInBtn);
    } else {
      const filteredDms = dmRooms.filter(filterMatch);
      if (!filteredDms.length) {
        dmListEl.append(el('p', 'discord-empty-hint', q ? 'No matching chats.' : 'No DMs yet — click + New DM above.'));
      } else {
        filteredDms.forEach(r => dmListEl.append(buildChannelButton(r)));
      }
    }
  }

  if (squadListEl) {
    squadListEl.replaceChildren();
    if (!isSignedInUser()) {
      squadListEl.append(el('p', 'discord-empty-hint', 'Sign in to view your team squad channels.'));
    } else {
      const filteredSquads = squadRooms.filter(filterMatch);
      if (!filteredSquads.length) {
        squadListEl.append(el('p', 'discord-empty-hint', q ? 'No matching team channels.' : 'Join or create a team to unlock squad channels.'));
      } else {
        filteredSquads.forEach(r => squadListEl.append(buildChannelButton(r)));
      }
    }
  }
}

async function renderMessagesSnapshot(snap) {
  const feed = byId('discord-messages-feed');
  if (!feed || !activeRoom) return;
  const roomId = activeRoom.id;
  const roomKind = activeRoom.kind;
  const encrypted = roomKind === 'dm';

  const decoded = await Promise.all(snap.docs.map(async docSnap => {
    const d = docSnap.data();
    const rawMsg = d.webText || d.text || d.messageText || '';
    const msgText = encrypted ? await decryptChatText(rawMsg, roomId) : rawMsg;
    const rawReply = d.replyToText || '';
    const replyText = rawReply ? (encrypted ? await decryptChatText(rawReply, roomId) : rawReply) : '';
    const senderName = d.senderName || d.senderUsername || (d.senderId === currentUser?.uid ? getSenderDisplayName() : 'Campus Builder');
    return {
      id: docSnap.id,
      senderId: d.senderId || '',
      senderName,
      avatarUrl: safeHttpsUrl(d.senderAvatarUrl || ''),
      text: msgText,
      replyText,
      type: d.type || 'text',
      mediaUrl: safeHttpsUrl(d.mediaUrl || ''),
      timestamp: d.timestamp,
      ms: toMs(d.timestamp, d.clientTs || 0)
    };
  }));

  decoded.sort((a, b) => a.ms - b.ms);
  if (!activeRoom || activeRoom.id !== roomId || activeRoom.kind !== roomKind) return;

  feed.replaceChildren();
  if (!decoded.length) {
    const empty = el('div', 'discord-empty-thread');
    const prefix = roomKind === 'dm' && !activeRoom.isGroup ? '@' : '#';
    empty.append(
      el('strong', '', `Welcome to ${prefix}${activeRoom.title}`),
      el('p', '', 'Start the conversation below — messages appear here in real time.')
    );
    feed.append(empty);
    return;
  }

  let prevSender = null;
  let prevMs = 0;

  for (const msg of decoded) {
    const grouped = prevSender === msg.senderId && msg.ms && prevMs && (msg.ms - prevMs) < 300000;
    prevSender = msg.senderId;
    prevMs = msg.ms;

    const isOwn = Boolean(currentUser && msg.senderId === currentUser.uid);
    const row = el('div', 'discord-msg-row' + (grouped ? ' grouped' : '') + (isOwn ? ' own' : ''));

    if (!grouped) {
      const av = el('div', 'discord-msg-avatar');
      if (msg.avatarUrl) {
        const img = document.createElement('img');
        img.src = msg.avatarUrl;
        img.alt = '';
        av.append(img);
      } else {
        av.textContent = (msg.senderName || 'U').slice(0, 1).toUpperCase();
      }
      row.append(av);
    } else {
      row.append(el('span', 'discord-msg-gutter-time', formatTime(msg.timestamp, msg.ms)));
    }

    const body = el('div', 'discord-msg-body');
    if (!grouped) {
      const head = el('div', 'discord-msg-head');
      head.append(
        el('strong', 'discord-msg-author', msg.senderName),
        el('span', 'discord-msg-time', formatTime(msg.timestamp, msg.ms))
      );
      body.append(head);
    }

    if (msg.replyText) {
      body.append(el('div', 'discord-msg-reply', `↩ ${msg.replyText.slice(0, 120)}`));
    }

    if (msg.type === 'image' && msg.mediaUrl) {
      const link = document.createElement('a');
      link.href = msg.mediaUrl;
      link.target = '_blank';
      link.rel = 'noopener';
      const img = document.createElement('img');
      img.className = 'discord-msg-image';
      img.src = msg.mediaUrl;
      img.alt = 'Shared chat image';
      link.append(img);
      body.append(link);
    }

    body.append(el('div', 'discord-msg-text', msg.text));

    const actions = el('div', 'discord-msg-actions');
    const replyBtn = el('button', 'discord-msg-act-btn', 'Reply');
    replyBtn.type = 'button';
    replyBtn.addEventListener('click', () => {
      replyDraft = { id: msg.id, senderName: msg.senderName, text: msg.text };
      renderReplyBanner();
      byId('discord-msg-input')?.focus();
    });
    actions.append(replyBtn);

    if (isOwn && !currentUser?.isAnonymous) {
      const delBtn = el('button', 'discord-msg-act-btn danger', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        const path = roomKind === 'lobby'
          ? ['lobby_channels', roomId, 'messages', msg.id]
          : roomKind === 'squad'
            ? ['projects', roomId, 'messages', msg.id]
            : ['chats', roomId, 'messages', msg.id];
        try {
          await deleteDoc(doc(db, ...path));
        } catch {
          window.showToast?.('error', 'Delete failed', 'Could not delete that message.');
        }
      });
      actions.append(delBtn);
    }

    row.append(body, actions);
    feed.append(row);
  }

  feed.scrollTop = feed.scrollHeight;
}

function selectChatRoom(room) {
  if (!room || !db) return;
  stopMessages?.();
  stopMessages = null;
  activeRoom = room;
  replyDraft = null;
  renderReplyBanner();
  updateRoomHeader();
  renderSidebar();

  const feed = byId('discord-messages-feed');
  if (!isSignedInUser()) {
    if (feed) {
      const card = el('div', 'discord-signin-card');
      const heading = el('strong', '', 'Sign in to join Campus Chat');
      const copy = el('p', '', 'Use the same Google or verified email account as the Android app to read and post in live campus channels.');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dashboard-btn dashboard-btn-primary';
      btn.textContent = 'Sign in';
      btn.addEventListener('click', () => window.openAuthModal?.('signin'));
      card.append(heading, copy, btn);
      feed.replaceChildren(card);
    }
    return;
  }

  if (feed) {
    feed.replaceChildren(el('p', 'discord-empty-hint', 'Loading messages…'));
  }

  if (room.kind === 'dm' && isSignedInUser() && room.unread > 0) {
    const batch = writeBatch(db);
    batch.update(doc(db, 'chats', room.id), { [`unreadCounts.${currentUser.uid}`]: 0 });
    batch.commit().catch(() => {});
  }

  const msgCol = room.kind === 'lobby'
    ? collection(db, 'lobby_channels', room.id, 'messages')
    : room.kind === 'squad'
      ? collection(db, 'projects', room.id, 'messages')
      : collection(db, 'chats', room.id, 'messages');

  stopMessages = onSnapshot(
    query(msgCol, orderBy('timestamp', 'asc'), limitToLast(60)),
    snap => { renderMessagesSnapshot(snap); },
    err => {
      console.warn('Chat listener error:', err?.code || err?.message);
      if (feed) feed.replaceChildren(el('p', 'discord-empty-hint', 'Messages unavailable. Check your sign-in or connection.'));
    }
  );
}

async function sendCurrentMessage(event) {
  if (event) event.preventDefault();
  if (!activeRoom || !db) return;
  const input = byId('discord-msg-input');
  const sendBtn = byId('discord-send-btn');
  const text = (input?.value || '').trim();
  if (!text) return;

  const room = activeRoom;
  if (!isSignedInUser()) {
    window.openAuthModal?.('signin');
    return;
  }

  const senderName = getSenderDisplayName();
  const currentReply = replyDraft;

  if (sendBtn) sendBtn.disabled = true;
  if (input) input.value = '';
  replyDraft = null;
  renderReplyBanner();

  try {
    if (room.kind === 'lobby') {
      const msgRef = doc(collection(db, 'lobby_channels', room.id, 'messages'));
      await setDoc(msgRef, {
        messageId: msgRef.id,
        senderId: currentUser.uid,
        senderName,
        messageText: text,
        replyToId: currentReply?.id || null,
        replyToText: currentReply ? currentReply.text.slice(0, 200) : null,
        timestamp: serverTimestamp(),
        clientTs: Date.now()
      });
    } else if (room.kind === 'squad') {
      const msgRef = doc(collection(db, 'projects', room.id, 'messages'));
      const payload = {
        text,
        messageText: text,
        senderId: currentUser.uid,
        senderName,
        senderUsername: senderName,
        timestamp: serverTimestamp()
      };
      const batch = writeBatch(db);
      batch.set(msgRef, payload);
      batch.set(doc(db, 'hl_teams', room.id, 'messages', msgRef.id), payload);
      await batch.commit();
    } else {
      const encryptedText = await encryptChatText(text, room.id);
      const encryptedReply = currentReply ? await encryptChatText(currentReply.text, room.id) : null;
      const receiverId = !room.isGroup
        ? (room.participants?.find(p => p !== currentUser.uid) || '')
        : '';

      const chatRoomRef = doc(db, 'chats', room.id);
      const msgRef = doc(collection(chatRoomRef, 'messages'));

      const msgData = {
        messageId: msgRef.id,
        senderId: currentUser.uid,
        senderUsername: senderName,
        receiverId,
        messageText: encryptedText,
        type: 'text',
        timestamp: serverTimestamp(),
        status: 'sent',
        replyToId: currentReply?.id || null,
        replyToText: encryptedReply
      };

      const roomSnap = await getDoc(chatRoomRef);
      const batch = writeBatch(db);
      if (!roomSnap.exists()) {
        batch.set(chatRoomRef, {
          chatId: room.id,
          lastMessage: encryptedText,
          lastTimestamp: serverTimestamp(),
          isGroup: Boolean(room.isGroup),
          participants: room.participants?.length ? room.participants : [currentUser.uid, receiverId].filter(Boolean),
          unreadCounts: receiverId ? { [receiverId]: 1, [currentUser.uid]: 0 } : {}
        });
      } else {
        const roomUpdate = {
          chatId: room.id,
          lastMessage: encryptedText,
          lastTimestamp: serverTimestamp(),
          isGroup: Boolean(room.isGroup)
        };
        for (const pUid of (room.participants || [])) {
          if (pUid && pUid !== currentUser.uid) {
            roomUpdate[`unreadCounts.${pUid}`] = increment(1);
          }
        }
        batch.update(chatRoomRef, roomUpdate);
      }
      batch.set(msgRef, msgData);
      await batch.commit();
    }
  } catch (err) {
    if (input && !input.value) input.value = text;
    window.showToast?.('error', 'Message not sent', err?.message || 'Check your connection and try again.');
  } finally {
    if (sendBtn) sendBtn.disabled = false;
    input?.focus();
  }
}

async function openNewDmPicker() {
  const panel = byId('discord-new-dm-panel');
  const listEl = byId('discord-user-picker-list');
  if (!panel || !listEl || !db || !isSignedInUser()) return;
  pickerOpen = !pickerOpen;
  panel.hidden = !pickerOpen;
  if (!pickerOpen) return;

  listEl.replaceChildren(el('p', 'discord-empty-hint', 'Loading campus students…'));
  try {
    const snap = await getDocs(query(collection(db, 'users'), limit(60)));
    directoryUsers = snap.docs
      .map(d => {
        const data = d.data();
        return {
          uid: d.id,
          ...data,
          displayLabel: data.name || data.displayName || data.username || data.email?.split('@')[0] || ''
        };
      })
      .filter(u => u.uid !== currentUser.uid && u.displayLabel);
    renderUserPicker('');
  } catch {
    listEl.replaceChildren(el('p', 'discord-empty-hint', 'Could not load student directory.'));
  }
}

function renderUserPicker(filterText) {
  const listEl = byId('discord-user-picker-list');
  if (!listEl) return;
  const q = (filterText || '').trim().toLowerCase();
  const matches = directoryUsers.filter(u =>
    !q || (u.displayLabel || '').toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q) || (u.collegeName || '').toLowerCase().includes(q)
  ).slice(0, 18);

  listEl.replaceChildren();
  if (!matches.length) {
    listEl.append(el('p', 'discord-empty-hint', 'No matching students found.'));
    return;
  }
  for (const u of matches) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'discord-picker-user';
    const meta = [u.username ? `@${u.username}` : '', u.collegeName || ''].filter(Boolean).join(' · ');
    btn.append(el('strong', '', u.displayLabel), el('span', '', meta || 'Campus Student'));
    btn.addEventListener('click', () => startDirectChat(u));
    listEl.append(btn);
  }
}

async function startDirectChat(targetUser) {
  if (!isSignedInUser() || !db || !targetUser?.uid) return;
  const chatId = getDmChatId(currentUser.uid, targetUser.uid);
  const chatRef = doc(db, 'chats', chatId);
  try {
    const existing = await getDoc(chatRef);
    if (!existing.exists()) {
      await setDoc(chatRef, {
        chatId,
        isGroup: false,
        participants: [currentUser.uid, targetUser.uid],
        lastMessage: '',
        lastTimestamp: serverTimestamp(),
        unreadCounts: { [currentUser.uid]: 0, [targetUser.uid]: 0 }
      });
    }
    pickerOpen = false;
    const panel = byId('discord-new-dm-panel');
    if (panel) panel.hidden = true;
    selectChatRoom({
      id: chatId,
      kind: 'dm',
      title: targetUser.displayLabel || targetUser.name || 'Direct conversation',
      subtitle: targetUser.collegeName || 'Direct Message',
      isGroup: false,
      participants: [currentUser.uid, targetUser.uid],
      preview: '',
      unread: 0
    });
  } catch (err) {
    window.showToast?.('error', 'Could not start chat', err?.message || 'Try again in a moment.');
  }
}

async function hydrateRooms(snap) {
  if (!isSignedInUser()) return;
  const uid = currentUser.uid;
  const rooms = await Promise.all(snap.docs
    .filter(item => /^[A-Za-z0-9_-]{1,128}$/.test(item.id))
    .map(async item => {
      const d = item.data();
      const isGroup = d.isGroup === true;
      const participants = Array.isArray(d.participants) ? d.participants : [];
      let title = isGroup ? (d.groupName || 'Group conversation') : 'Direct conversation';
      let subtitle = isGroup ? `${participants.length} members` : 'Direct Message';

      if (!isGroup) {
        const peerUid = participants.find(p => p !== uid) || item.id.split('_').find(p => p && p !== uid);
        if (peerUid) {
          const peer = await resolveUserInfo(peerUid);
          if (peer) {
            title = peer.name;
            subtitle = peer.college || (peer.username ? `@${peer.username}` : 'Direct Message');
          }
        }
      }

      const rawLast = typeof d.lastMessage === 'string' ? d.lastMessage : '';
      const preview = rawLast ? await decryptChatText(rawLast, item.id) : 'No messages yet';
      const unreadVal = d.unreadCounts?.[uid];
      return {
        id: item.id,
        kind: 'dm',
        title,
        subtitle,
        isGroup,
        participants,
        preview,
        unread: Number.isSafeInteger(unreadVal) && unreadVal > 0 ? unreadVal : 0,
        lastMs: toMs(d.lastTimestamp)
      };
    }));

  rooms.sort((a, b) => b.lastMs - a.lastMs);
  dmRooms = rooms;
  renderSidebar();

  if (pendingRoomId) {
    const match = getAllRooms().find(r => r.id === pendingRoomId);
    if (match) {
      pendingRoomId = null;
      selectChatRoom(match);
    }
  } else if (activeRoom?.kind === 'dm') {
    const updated = rooms.find(r => r.id === activeRoom.id);
    if (updated) {
      activeRoom = updated;
      updateRoomHeader();
    }
  }
}

function hydrateSquadRooms(snap) {
  squadRooms = snap.docs
    .map(item => {
      const d = item.data() || {};
      const title = [d.displayTitle, d.name, d.title]
        .find(v => typeof v === 'string' && v.trim())?.trim();
      if (!title) return null;
      return {
        id: item.id,
        kind: 'squad',
        title,
        subtitle: d.hackathonName || 'Squad Channel',
        isGroup: true,
        participants: Array.isArray(d.members) ? d.members : [],
        preview: d.hackathonName ? `Squad · ${d.hackathonName}` : 'Team channel',
        unread: 0,
        lastMs: toMs(d.createdAt)
      };
    })
    .filter(Boolean);
  renderSidebar();

  if (pendingRoomId) {
    const match = getAllRooms().find(r => r.id === pendingRoomId);
    if (match) {
      pendingRoomId = null;
      selectChatRoom(match);
    }
  }
}

function cleanupUserWatchers() {
  stopRooms?.(); stopSquads?.();
  stopRooms = stopSquads = null;
  dmRooms = [];
  squadRooms = [];
  currentProfileName = '';
  pickerOpen = false;
  const panel = byId('discord-new-dm-panel');
  if (panel) panel.hidden = true;
}

function watchUserChats(user) {
  cleanupUserWatchers();
  currentUser = user;
  renderSidebar();

  if (!activeRoom || activeRoom.kind !== 'lobby') {
    selectChatRoom(LOBBY_CHANNELS[0]);
  }

  if (!isSignedInUser()) return;

  resolveUserInfo(user.uid).then(info => {
    if (info?.name) currentProfileName = info.name;
  });

  stopRooms = onSnapshot(
    query(collection(db, 'chats'), where('participants', 'array-contains', user.uid), limit(40)),
    snap => { if (!snap.metadata.fromCache) hydrateRooms(snap); },
    () => {}
  );

  stopSquads = onSnapshot(
    query(collection(db, 'projects'), where('members', 'array-contains', user.uid), limit(25)),
    snap => { if (!snap.metadata.fromCache) hydrateSquadRooms(snap); },
    () => {}
  );
}

window.openCampusChat = function openCampusChat(roomId) {
  window.switchTab?.('chat');
  if (!roomId) return;
  const match = getAllRooms().find(r => r.id === roomId);
  if (match) {
    pendingRoomId = null;
    selectChatRoom(match);
  } else {
    pendingRoomId = roomId;
  }
};

function bindUiEvents() {
  byId('discord-channel-search')?.addEventListener('input', renderSidebar);
  byId('discord-new-dm-btn')?.addEventListener('click', openNewDmPicker);
  byId('discord-user-search')?.addEventListener('input', e => renderUserPicker(e.target.value));
  byId('discord-reply-cancel')?.addEventListener('click', () => {
    replyDraft = null;
    renderReplyBanner();
  });
  byId('discord-composer-form')?.addEventListener('submit', sendCurrentMessage);
  byId('discord-msg-input')?.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendCurrentMessage(e);
    }
  });
  byId('discord-mobile-channels-btn')?.addEventListener('click', () => {
    byId('discord-chat-shell')?.classList.toggle('mobile-channels-open');
  });
}

async function initCampusChat() {
  bindUiEvents();
  renderSidebar();
  try {
    const services = await firebaseServices();
    auth = services.auth;
    db = getFirestore(services.app);
    selectChatRoom(LOBBY_CHANNELS[0]);
    stopAuth?.();
    stopAuth = onIdTokenChanged(auth, user => watchUserChats(user));
  } catch {
    updateRoomHeader();
  }
}

initCampusChat();
