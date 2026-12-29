import { onIdTokenChanged } from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';
import {
  collection, deleteDoc, doc, getDoc, getDocs, getFirestore, increment, limit, limitToLast,
  onSnapshot, orderBy, query, serverTimestamp, setDoc, updateDoc, where, writeBatch
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js';
import { firebaseServices } from './firebase-services.js';

const MASTER_SEED = 'U1N_PRO_SECURE_ENCRYPTION_KEY_2024';
const byId = id => document.getElementById(id);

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

function formatTime(ts) {
  const date = ts?.toDate ? ts.toDate() : (typeof ts === 'number' ? new Date(ts) : null);
  if (!date || Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function toMs(ts) {
  if (ts?.toMillis) return ts.toMillis();
  if (typeof ts === 'number') return ts;
  return 0;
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

function getAllRooms() {
  return [...dmRooms, ...squadRooms];
}

async function resolveUserInfo(uid) {
  if (!uid || !db) return null;
  if (userCache.has(uid)) return userCache.get(uid);
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    const data = snap.exists() ? snap.data() : null;
    const info = data ? {
      uid,
      name: data.name || data.username || 'Campus Builder',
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

function renderSignedOutState() {
  const signedOut = byId('discord-chat-auth-gate');
  const shell = byId('discord-chat-shell');
  if (signedOut) signedOut.hidden = false;
  if (shell) shell.hidden = true;
}

function renderSignedInState() {
  const signedOut = byId('discord-chat-auth-gate');
  const shell = byId('discord-chat-shell');
  if (signedOut) signedOut.hidden = true;
  if (shell) shell.hidden = false;
}

function updateRoomHeader() {
  const titleEl = byId('discord-room-title');
  const metaEl = byId('discord-room-meta');
  const iconEl = byId('discord-room-icon');
  const input = byId('discord-msg-input');
  const sendBtn = byId('discord-send-btn');

  if (!activeRoom) {
    if (iconEl) iconEl.textContent = '#';
    if (titleEl) titleEl.textContent = 'Select a conversation';
    if (metaEl) metaEl.textContent = 'Pick a DM, group chat, or team channel on the left — or start a new DM.';
    if (input) { input.disabled = true; input.placeholder = 'Select a chat to start messaging…'; }
    if (sendBtn) sendBtn.disabled = true;
    return;
  }

  if (iconEl) iconEl.textContent = activeRoom.isProjectSync || activeRoom.isGroup ? '#' : '@';
  if (titleEl) titleEl.textContent = activeRoom.title || 'Conversation';
  if (metaEl) {
    metaEl.textContent = activeRoom.isProjectSync
      ? 'Team Squad Channel · Synced with Android & Teams'
      : activeRoom.isGroup
        ? `Group Chat · ${(activeRoom.participants?.length || 1)} members`
        : (activeRoom.subtitle || 'Direct Message · End-to-app synced');
  }
  if (input) {
    input.disabled = false;
    input.placeholder = `Message ${activeRoom.isProjectSync || activeRoom.isGroup ? '#' : '@'}${activeRoom.title || 'chat'}…`;
  }
  if (sendBtn) sendBtn.disabled = false;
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
  btn.className = 'discord-channel-btn' + (activeRoom?.id === room.id && activeRoom?.isProjectSync === room.isProjectSync ? ' active' : '');

  const badge = el('span', 'discord-channel-glyph', room.isProjectSync || room.isGroup ? '#' : (room.title || 'C').slice(0, 1).toUpperCase());
  const copy = el('span', 'discord-channel-copy');
  const topRow = el('span', 'discord-channel-top');
  topRow.append(el('span', 'discord-channel-name', room.title || 'Conversation'));
  if (room.unread > 0) {
    topRow.append(el('span', 'discord-unread-pill', String(room.unread)));
  }
  copy.append(topRow, el('span', 'discord-channel-sub', room.preview || (room.isProjectSync ? 'Team squad chat' : 'No messages yet')));
  btn.append(badge, copy);

  btn.addEventListener('click', () => {
    selectChatRoom(room);
    byId('discord-chat-shell')?.classList.remove('mobile-channels-open');
  });
  return btn;
}

function renderSidebar() {
  const dmListEl = byId('discord-dm-list');
  const squadListEl = byId('discord-squad-list');
  const q = (byId('discord-channel-search')?.value || '').trim().toLowerCase();
  if (!dmListEl || !squadListEl) return;

  const filterMatch = r => !q || (r.title || '').toLowerCase().includes(q) || (r.preview || '').toLowerCase().includes(q);
  const filteredDms = dmRooms.filter(filterMatch);
  const filteredSquads = squadRooms.filter(filterMatch);

  dmListEl.replaceChildren();
  if (!filteredDms.length) {
    dmListEl.append(el('p', 'discord-empty-hint', q ? 'No matching chats.' : 'No direct or group chats yet. Click + New DM.'));
  } else {
    filteredDms.forEach(r => dmListEl.append(buildChannelButton(r)));
  }

  squadListEl.replaceChildren();
  if (!filteredSquads.length) {
    squadListEl.append(el('p', 'discord-empty-hint', q ? 'No matching team channels.' : 'Join or create a team to unlock squad channels.'));
  } else {
    filteredSquads.forEach(r => squadListEl.append(buildChannelButton(r)));
  }
}

async function renderMessagesSnapshot(snap) {
  const feed = byId('discord-messages-feed');
  if (!feed || !activeRoom) return;
  const roomId = activeRoom.id;
  const isProjectSync = activeRoom.isProjectSync;

  const decoded = await Promise.all(snap.docs.map(async docSnap => {
    const d = docSnap.data();
    const rawMsg = d.webText || d.text || d.messageText || '';
    const msgText = isProjectSync ? rawMsg : await decryptChatText(rawMsg, roomId);
    const rawReply = d.replyToText || '';
    const replyText = rawReply ? (isProjectSync ? rawReply : await decryptChatText(rawReply, roomId)) : '';
    const senderName = d.senderName || d.senderUsername || (d.senderId === currentUser?.uid ? (currentProfileName || currentUser?.displayName || 'You') : 'Campus Builder');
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
      ms: toMs(d.timestamp)
    };
  }));

  if (!activeRoom || activeRoom.id !== roomId) return;

  feed.replaceChildren();
  if (!decoded.length) {
    const empty = el('div', 'discord-empty-thread');
    empty.append(
      el('strong', '', `Welcome to ${activeRoom.isProjectSync || activeRoom.isGroup ? '#' : '@'}${activeRoom.title}`),
      el('p', '', 'Messages sent here sync in real time with the Android app.')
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

    const row = el('div', 'discord-msg-row' + (grouped ? ' grouped' : '') + (msg.senderId === currentUser?.uid ? ' own' : ''));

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
      row.append(el('span', 'discord-msg-gutter-time', formatTime(msg.timestamp)));
    }

    const body = el('div', 'discord-msg-body');
    if (!grouped) {
      const head = el('div', 'discord-msg-head');
      head.append(
        el('strong', 'discord-msg-author', msg.senderName),
        el('span', 'discord-msg-time', formatTime(msg.timestamp) || 'Just now')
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

    if (msg.senderId === currentUser?.uid) {
      const delBtn = el('button', 'discord-msg-act-btn danger', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        const colPath = isProjectSync ? ['projects', roomId, 'messages', msg.id] : ['chats', roomId, 'messages', msg.id];
        try {
          await deleteDoc(doc(db, ...colPath));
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
  if (feed) {
    feed.replaceChildren(el('p', 'discord-empty-hint', 'Loading conversation…'));
  }

  if (!room.isProjectSync && currentUser && room.unread > 0) {
    updateDoc(doc(db, 'chats', room.id), { [`unreadCounts.${currentUser.uid}`]: 0 }).catch(() => {});
  }

  const msgCol = room.isProjectSync
    ? collection(db, 'projects', room.id, 'messages')
    : collection(db, 'chats', room.id, 'messages');

  stopMessages = onSnapshot(
    query(msgCol, orderBy('timestamp', 'asc'), limitToLast(60)),
    snap => { renderMessagesSnapshot(snap); },
    () => {
      if (feed) feed.replaceChildren(el('p', 'discord-empty-hint', 'Messages unavailable. Check your sign-in or connection.'));
    }
  );
}

async function sendCurrentMessage(event) {
  if (event) event.preventDefault();
  if (!currentUser || !activeRoom || !db) return;
  const input = byId('discord-msg-input');
  const sendBtn = byId('discord-send-btn');
  const text = (input?.value || '').trim();
  if (!text) return;

  const senderName = currentProfileName || currentUser.displayName || 'Campus Builder';
  const room = activeRoom;
  const currentReply = replyDraft;

  if (sendBtn) sendBtn.disabled = true;
  if (input) input.value = '';
  replyDraft = null;
  renderReplyBanner();

  try {
    if (room.isProjectSync) {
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

      const roomUpdate = {
        chatId: room.id,
        lastMessage: encryptedText,
        lastTimestamp: serverTimestamp(),
        isGroup: Boolean(room.isGroup)
      };
      if (!room.isGroup && receiverId) {
        roomUpdate.participants = [currentUser.uid, receiverId];
      }

      const batch = writeBatch(db);
      batch.set(chatRoomRef, roomUpdate, { merge: true });
      for (const pUid of (room.participants || [])) {
        if (pUid && pUid !== currentUser.uid) {
          batch.set(chatRoomRef, { unreadCounts: { [pUid]: increment(1) } }, { merge: true });
        }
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
  if (!panel || !listEl || !db || !currentUser) return;
  pickerOpen = !pickerOpen;
  panel.hidden = !pickerOpen;
  if (!pickerOpen) return;

  listEl.replaceChildren(el('p', 'discord-empty-hint', 'Loading campus students…'));
  try {
    const snap = await getDocs(query(collection(db, 'users'), limit(50)));
    directoryUsers = snap.docs
      .map(d => ({ uid: d.id, ...d.data() }))
      .filter(u => u.uid !== currentUser.uid && typeof u.name === 'string' && u.name.trim());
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
    !q || (u.name || '').toLowerCase().includes(q) || (u.username || '').toLowerCase().includes(q) || (u.collegeName || '').toLowerCase().includes(q)
  ).slice(0, 15);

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
    btn.append(el('strong', '', u.name), el('span', '', meta || 'Campus Student'));
    btn.addEventListener('click', () => startDirectChat(u));
    listEl.append(btn);
  }
}

async function startDirectChat(targetUser) {
  if (!currentUser || !db || !targetUser?.uid) return;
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
      title: targetUser.name || 'Direct conversation',
      subtitle: targetUser.collegeName || 'Direct Message',
      isGroup: false,
      isProjectSync: false,
      participants: [currentUser.uid, targetUser.uid],
      preview: '',
      unread: 0
    });
  } catch (err) {
    window.showToast?.('error', 'Could not start chat', err?.message || 'Try again in a moment.');
  }
}

async function hydrateRooms(snap) {
  if (!currentUser) return;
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
        title,
        subtitle,
        isGroup,
        isProjectSync: false,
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
  } else if (!activeRoom && rooms.length) {
    selectChatRoom(rooms[0]);
  } else if (activeRoom && !activeRoom.isProjectSync) {
    const updated = rooms.find(r => r.id === activeRoom.id);
    if (updated) {
      activeRoom = updated;
      updateRoomHeader();
    }
  }
}

function hydrateSquadRooms(snap) {
  squadRooms = snap.docs
    .filter(item => typeof item.data()?.title === 'string')
    .map(item => {
      const d = item.data();
      return {
        id: item.id,
        title: d.title,
        subtitle: d.hackathonName || 'Squad Channel',
        isGroup: true,
        isProjectSync: true,
        participants: Array.isArray(d.members) ? d.members : [],
        preview: d.hackathonName ? `Squad · ${d.hackathonName}` : 'Team channel',
        unread: 0,
        lastMs: toMs(d.createdAt)
      };
    });
  renderSidebar();

  if (pendingRoomId) {
    const match = getAllRooms().find(r => r.id === pendingRoomId);
    if (match) {
      pendingRoomId = null;
      selectChatRoom(match);
    }
  }
}

function cleanupChatWatchers() {
  stopRooms?.(); stopSquads?.(); stopMessages?.();
  stopRooms = stopSquads = stopMessages = null;
  dmRooms = [];
  squadRooms = [];
  activeRoom = null;
  replyDraft = null;
  currentProfileName = '';
}

function watchUserChats(user) {
  cleanupChatWatchers();
  currentUser = user;
  if (!user || user.isAnonymous) {
    renderSignedOutState();
    return;
  }

  renderSignedInState();
  updateRoomHeader();
  renderReplyBanner();

  resolveUserInfo(user.uid).then(info => {
    if (info?.name) currentProfileName = info.name;
  });

  stopRooms = onSnapshot(
    query(collection(db, 'chats'), where('participants', 'array-contains', user.uid), limit(40)),
    snap => { if (!snap.metadata.fromCache) hydrateRooms(snap); },
    () => {
      const dmListEl = byId('discord-dm-list');
      if (dmListEl) dmListEl.replaceChildren(el('p', 'discord-empty-hint', 'Conversations unavailable.'));
    }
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
  try {
    const services = await firebaseServices();
    auth = services.auth;
    db = getFirestore(services.app);
    stopAuth?.();
    stopAuth = onIdTokenChanged(auth, user => watchUserChats(user));
  } catch {
    renderSignedOutState();
  }
}

initCampusChat();
