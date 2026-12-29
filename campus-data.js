import {
  createUserWithEmailAndPassword, getRedirectResult, GoogleAuthProvider, linkWithPopup, linkWithRedirect,
  onIdTokenChanged, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword,
  signInWithPopup, signInWithRedirect, signOut, updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  addDoc, collection, deleteDoc, doc, getDocs, getFirestore, limit, onSnapshot, orderBy, query,
  runTransaction, serverTimestamp, setDoc, updateDoc, where
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { firebaseServices } from './firebase-services.js';

export async function connectCampus(onUserChanged) {
  const { app, auth } = await firebaseServices();
  const db = getFirestore(app);
  const projects = collection(db, 'projects');
  const events = collection(db, 'campusEvents');
  const vaultCol = collection(db, 'vault');
  onIdTokenChanged(auth, onUserChanged);
  await auth.authStateReady();
  const redirectResult = await getRedirectResult(auth).catch(() => null);
  if (redirectResult?.user) {
    onUserChanged(redirectResult.user);
  }

  return {
    signIn: (email, password) => signInWithEmailAndPassword(auth, email, password),
    async signInWithGoogle() {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      try {
        return await signInWithPopup(auth, provider);
      } catch (error) {
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(error?.code)) {
          await signInWithRedirect(auth, provider);
          return null;
        }
        throw error;
      }
    },
    async linkWithGoogle() {
      const user = auth.currentUser;
      if (!user) {
        throw Object.assign(new Error('No Firebase account signed in.'), { code: 'campus/no-user' });
      }
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      try {
        const result = await linkWithPopup(user, provider);
        await result.user.reload();
        await result.user.getIdToken(true);
        return result;
      } catch (error) {
        if (error?.code === 'auth/provider-already-linked') {
          await user.reload();
          await user.getIdToken(true);
          return { user, alreadyLinked: true };
        }
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(error?.code)) {
          await linkWithRedirect(user, provider);
          return null;
        }
        throw error;
      }
    },
    async register(email, password, displayName) {
      const { user } = await createUserWithEmailAndPassword(auth, email, password);
      await updateProfile(user, { displayName });
      await sendEmailVerification(user);
      return user;
    },
    resetPassword: email => sendPasswordResetEmail(auth, email),
    sendVerification: () => sendEmailVerification(auth.currentUser),
    async refreshVerification() {
      const user = auth.currentUser;
      if (!user) return null;
      await user.reload();
      await user.getIdToken(true);
      return user;
    },
    async saveName(displayName) {
      const user = auth.currentUser;
      await updateProfile(user, { displayName });
      await user.getIdToken(true);
      return user;
    },
    signOut: () => signOut(auth),
    watchTeams(onData, onError) {
      return onSnapshot(projects, { includeMetadataChanges: true }, snapshot => {
        if (snapshot.metadata.fromCache) return;
        const teams = snapshot.docs.map(toCampusTeam).filter(Boolean);
        const now = Date.now();
        teams.sort((a, b) => Number(b.boostUntil > now) - Number(a.boostUntil > now) || b.createdAt - a.createdAt);
        onData(teams);
      }, onError);
    },
    watchEvents(onData, onError) {
      return onSnapshot(query(events, where('published', '==', true), limit(150)), snapshot => {
        onData(snapshot.docs.map(item => ({ ...item.data(), id: item.id })));
      }, onError);
    },
    async createTeam(team) {
      const user = auth.currentUser;
      const project = doc(projects);
      await setDoc(project, {
        projectId: project.id, title: team.name, description: team.desc,
        hackathonName: team.hackathon, lookingFor: team.openRoles,
        skillsRequired: team.techStack.split(',').map(skill => skill.trim()).filter(Boolean).slice(0, 30),
        tags: team.hackathon ? ['Hackathon'] : [], status: 'Open', progress: 0, source: 'newtonslobby',
        ownerId: user.uid, ownerName: user.displayName,
        members: [user.uid], maxTeamSize: team.max, chatGroupId: project.id,
        createdAt: serverTimestamp()
      });
    },
    joinTeam(teamId) {
      const uid = auth.currentUser.uid;
      return runTransaction(db, async transaction => {
        const target = doc(projects, teamId);
        const snapshot = await transaction.get(target);
        if (!snapshot.exists()) return 'missing';
        const project = snapshot.data();
        const team = toCampusTeam(snapshot);
        if (!team) return 'missing';
        if (team.memberIds.includes(uid)) return 'joined';
        if (String(project.status).toLowerCase() === 'completed') return 'missing';
        if (project.members.length >= team.max) return 'full';
        transaction.update(target, { members: [...project.members, uid] });
        return 'joined';
      });
    },
    completeTeam(teamId) {
      const uid = auth.currentUser?.uid;
      if (!uid) return Promise.resolve('unauthenticated');
      return runTransaction(db, async transaction => {
        const target = doc(projects, teamId);
        const snapshot = await transaction.get(target);
        if (!snapshot.exists()) return 'missing';
        const project = snapshot.data();
        if (project.ownerId !== uid) return 'forbidden';
        if (String(project.status).toLowerCase() === 'completed') return 'completed';
        transaction.update(target, { status: 'Completed', progress: 100 });
        return 'completed';
      });
    },
    isSignedIn: () => Boolean(auth.currentUser),
    speedlink: {
      watchQueue(onPeers, onError) {
        const qRef = collection(db, 'calls', 'speedlink_lobby', 'peers');
        return onSnapshot(qRef, snapshot => {
          onPeers(snapshot.docs.map(d => ({ ...d.data(), peerId: d.id })));
        }, onError);
      },
      upsertQueuePeer(peerId, data) {
        return setDoc(doc(db, 'calls', 'speedlink_lobby', 'peers', peerId), {
          ...data,
          peerId,
          lastSeen: Date.now()
        }, { merge: true });
      },
      removeQueuePeer(peerId) {
        if (!peerId) return Promise.resolve();
        return deleteDoc(doc(db, 'calls', 'speedlink_lobby', 'peers', peerId)).catch(() => {});
      },
      tryMatch(myPeer, targetPeerId) {
        const myRef = doc(db, 'calls', 'speedlink_lobby', 'peers', myPeer.peerId);
        const targetRef = doc(db, 'calls', 'speedlink_lobby', 'peers', targetPeerId);
        return runTransaction(db, async transaction => {
          const [mySnap, targetSnap] = await Promise.all([transaction.get(myRef), transaction.get(targetRef)]);
          if (!mySnap.exists() || !targetSnap.exists()) return null;
          const mine = mySnap.data();
          const target = targetSnap.data();
          const now = Date.now();
          if (mine.status !== 'waiting' || target.status !== 'waiting') return null;
          if (typeof target.lastSeen !== 'number' || now - target.lastSeen > 35000) return null;
          const callRef = doc(collection(db, 'calls'));
          transaction.set(callRef, {
            callId: callRef.id,
            callerId: myPeer.peerId,
            calleeId: targetPeerId,
            callerName: myPeer.name,
            calleeName: target.name || 'Campus Peer',
            callerVideo: Boolean(myPeer.videoOn),
            calleeVideo: Boolean(target.videoOn),
            status: 'active',
            createdAt: serverTimestamp()
          });
          transaction.update(myRef, {
            status: 'matched',
            role: 'caller',
            callId: callRef.id,
            partnerId: targetPeerId,
            partnerName: target.name || 'Campus Peer',
            partnerCollege: target.college || 'Verified Builder',
            partnerAvatar: target.avatar || '🎓',
            lastSeen: now
          });
          transaction.update(targetRef, {
            status: 'matched',
            role: 'callee',
            callId: callRef.id,
            partnerId: myPeer.peerId,
            partnerName: myPeer.name,
            partnerCollege: myPeer.college || 'Verified Builder',
            partnerAvatar: myPeer.avatar || '🎓',
            lastSeen: now
          });
          return {
            callId: callRef.id,
            role: 'caller',
            partner: {
              peerId: targetPeerId,
              name: target.name || 'Campus Peer',
              college: target.college || 'Verified Builder',
              avatar: target.avatar || '🎓'
            }
          };
        });
      },
      watchCall(callId, onCall, onError) {
        return onSnapshot(doc(db, 'calls', callId), snapshot => {
          onCall(snapshot.exists() ? { ...snapshot.data(), id: snapshot.id } : null);
        }, onError);
      },
      updateCall(callId, patch) {
        return updateDoc(doc(db, 'calls', callId), patch).catch(() => {});
      },
      endCall(callId) {
        if (!callId) return Promise.resolve();
        return updateDoc(doc(db, 'calls', callId), { status: 'ended', endedAt: Date.now() }).catch(() => {});
      },
      addCandidate(callId, subcol, candidate) {
        return addDoc(collection(db, 'calls', callId, subcol), candidate).catch(() => {});
      },
      watchCandidates(callId, subcol, onAdded) {
        return onSnapshot(collection(db, 'calls', callId, subcol), snapshot => {
          snapshot.docChanges().forEach(change => {
            if (change.type === 'added') onAdded(change.doc.id, change.doc.data());
          });
        });
      },
      sendChat(callId, payload) {
        return addDoc(collection(db, 'calls', callId, 'messages'), {
          ...payload,
          clientTs: Date.now(),
          createdAt: serverTimestamp()
        });
      },
      watchChats(callId, onMessages) {
        return onSnapshot(query(collection(db, 'calls', callId, 'messages'), limit(100)), snapshot => {
          const msgs = snapshot.docs
            .map(d => ({ ...d.data(), id: d.id }))
            .sort((a, b) => (a.clientTs || 0) - (b.clientTs || 0));
          onMessages(msgs);
        });
      },
      sendReaction(callId, payload) {
        return addDoc(collection(db, 'calls', callId, 'reactions'), {
          ...payload,
          clientTs: Date.now()
        }).catch(() => {});
      },
      watchReactions(callId, onAdded) {
        return onSnapshot(collection(db, 'calls', callId, 'reactions'), snapshot => {
          snapshot.docChanges().forEach(change => {
            if (change.type === 'added') onAdded(change.doc.id, change.doc.data());
          });
        });
      }
    },
    vault: {
      watchItems(onData, onError) {
        return onSnapshot(query(vaultCol, limit(200)), snapshot => {
          const items = snapshot.docs.map(toVaultItem).filter(Boolean);
          items.sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
          onData(items);
        }, onError);
      },
      async uploadItem({ title, category, author, summary, file, fileName, fileExt, mimeType, codeText }) {
        const user = auth.currentUser;
        const uid = user ? user.uid : 'web-guest';
        const uploaderName = String(user?.displayName || author || 'Campus Builder').slice(0, 100);
        const docRef = doc(vaultCol);
        const nowMs = Date.now();
        const ext = String(fileExt || '').toLowerCase();
        const isPdf = ext === 'pdf';
        const rawCode = typeof codeText === 'string' ? codeText : '';
        const inlineLimit = 650000;
        const maxChunkedBytes = 10 * 1024 * 1024;
        const chunkBytes = 450000;

        let inlineCodeText = '';
        let codeSnippet = '';
        let hasChunks = false;
        let chunkCount = 0;

        if (!isPdf && typeof codeText === 'string' && new Blob([rawCode]).size <= inlineLimit) {
          inlineCodeText = rawCode;
          codeSnippet = rawCode.split(/\r?\n/).slice(0, 4).join('\n').slice(0, 800);
        } else if (file) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (bytes.length === 0 || bytes.length > maxChunkedBytes) {
            throw new Error('Choose a non-empty file up to 10 MB for cloud Study Vault storage.');
          }
          hasChunks = true;
          chunkCount = Math.ceil(bytes.length / chunkBytes);
          for (let i = 0; i < chunkCount; i++) {
            const slice = bytes.subarray(i * chunkBytes, Math.min((i + 1) * chunkBytes, bytes.length));
            await setDoc(doc(db, 'vault', docRef.id, 'chunks', String(i)), {
              index: i,
              data: bytesToBase64(slice),
              uploaderId: uid
            });
          }
          if (!isPdf && rawCode) {
            codeSnippet = rawCode.split(/\r?\n/).slice(0, 4).join('\n').slice(0, 800);
          }
        }

        const safeExt = ext.slice(0, 20);
        const payload = {
          itemId: docRef.id,
          title: String(title || '').slice(0, 200),
          type: String(category || 'Code').slice(0, 60),
          category: String(category || 'Code').slice(0, 60),
          description: String(summary || '').slice(0, 15000),
          previewText: String(summary || '').slice(0, 15000),
          uploaderId: uid,
          uploaderName,
          author: uploaderName,
          fileUrl: '',
          fileName: String(fileName || '').slice(0, 200),
          fileExt: safeExt,
          mimeType: String(mimeType || (isPdf ? 'application/pdf' : 'text/plain;charset=utf-8')).slice(0, 120),
          sizeBytes: file ? file.size : (inlineCodeText ? inlineCodeText.length : 0),
          sizeLabel: file ? `${Math.max(1, Math.round(file.size / 1024))} KB` : '',
          codeText: inlineCodeText,
          codeSnippet,
          hasChunks,
          chunkCount,
          price: 0,
          downloadCount: 0,
          tags: [String(category || 'Code').slice(0, 40), safeExt ? safeExt.toUpperCase() : 'FILE'],
          source: 'newtonslobby-web',
          createdAt: serverTimestamp(),
          createdAtMs: nowMs
        };
        await setDoc(docRef, payload);
        return toVaultItem({ id: docRef.id, data: () => payload });
      },
      async loadItemBlob(item) {
        if (!item?.id || !item.hasChunks) return null;
        const snap = await getDocs(query(collection(db, 'vault', item.id, 'chunks'), orderBy('index', 'asc')));
        const parts = snap.docs.map(d => base64ToBytes(d.data()?.data || ''));
        const total = parts.reduce((sum, arr) => sum + arr.length, 0);
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const arr of parts) {
          merged.set(arr, offset);
          offset += arr.length;
        }
        return new Blob([merged], {
          type: item.mimeType || (item.fileExt === 'pdf' ? 'application/pdf' : 'application/octet-stream')
        });
      }
    }
  };
}

function bytesToBase64(bytes) {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64 || '');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function inferVaultExtension(d) {
  if (typeof d.fileExt === 'string' && d.fileExt.trim()) return d.fileExt.trim().toLowerCase();
  const candidates = [d.fileName, d.fileUrl?.split('?')[0], d.title].filter(v => typeof v === 'string');
  for (const src of candidates) {
    const m = src.match(/\.([a-zA-Z0-9]{1,12})$/);
    if (m) return m[1].toLowerCase();
  }
  return '';
}

function normalizeVaultCategory(rawCategory, rawType, ext) {
  const allowed = new Set(['Code', 'CS', 'AI', 'Math', 'Hackathon']);
  if (allowed.has(rawCategory)) return rawCategory;
  if (allowed.has(rawType)) return rawType;
  if (ext && ext !== 'pdf') return 'Code';
  return 'CS';
}

function toVaultItem(snapshot) {
  const d = snapshot.data();
  if (!d || typeof d.title !== 'string' || !d.title.trim()) return null;
  const fileExt = inferVaultExtension(d);
  const category = normalizeVaultCategory(d.category, d.type, fileExt);
  const author = (typeof d.uploaderName === 'string' && d.uploaderName.trim())
    ? d.uploaderName
    : (typeof d.author === 'string' && d.author.trim() ? d.author : 'Campus Builder');
  const previewText = (typeof d.description === 'string' && d.description.trim())
    ? d.description
    : (typeof d.previewText === 'string' ? d.previewText : 'Shared study resource');
  return {
    id: snapshot.id,
    title: d.title,
    category,
    author,
    previewText,
    codeText: typeof d.codeText === 'string' && d.codeText.length ? d.codeText : undefined,
    codeSnippet: typeof d.codeSnippet === 'string' && d.codeSnippet.length ? d.codeSnippet : undefined,
    fileName: typeof d.fileName === 'string' && d.fileName ? d.fileName : undefined,
    fileExt: fileExt || undefined,
    mimeType: typeof d.mimeType === 'string' && d.mimeType ? d.mimeType : undefined,
    fileUrl: typeof d.fileUrl === 'string' && d.fileUrl ? d.fileUrl : undefined,
    hasChunks: Boolean(d.hasChunks),
    chunkCount: Number(d.chunkCount || 0),
    sizeLabel: typeof d.sizeLabel === 'string' ? d.sizeLabel : '',
    createdAtMs: typeof d.createdAtMs === 'number' ? d.createdAtMs : (d.createdAt?.toMillis?.() || 0),
    fromFirestore: true
  };
}

function toCampusTeam(snapshot) {
  const project = snapshot.data();
  if (typeof project.title !== 'string' || !project.title.trim() ||
      typeof project.ownerId !== 'string' || !project.ownerId ||
      !Array.isArray(project.members)) {
    return null;
  }

  const memberIds = project.members.map(member => typeof member === 'string' ? member : member?.uid);
  if (memberIds.some(member => typeof member !== 'string' || !member)) return null;

  const skills = Array.isArray(project.skillsRequired)
    ? project.skillsRequired.filter(skill => typeof skill === 'string') : [];
  const text = value => typeof value === 'string' ? value : '';
  return {
    id: snapshot.id,
    ownerId: project.ownerId,
    status: typeof project.status === 'string' && project.status.toLowerCase() === 'completed' ? 'Completed' : text(project.status) || 'Open',
    name: project.title,
    desc: text(project.description),
    leader: text(project.ownerName),
    hackathon: text(project.hackathonName),
    openRoles: text(project.lookingFor),
    techStack: skills.join(', '),
    tags: Array.isArray(project.tags) ? project.tags.filter(tag => typeof tag === 'string').join(', ') : '',
    max: Number.isInteger(project.maxTeamSize) && project.maxTeamSize > 0 ? project.maxTeamSize : 4,
    memberIds,
    createdAt: project.createdAt?.toMillis?.() || 0,
    boostUntil: project.boostUntil?.toMillis?.() || 0
  };
}
