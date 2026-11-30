import {
  createUserWithEmailAndPassword, GoogleAuthProvider, onIdTokenChanged, sendEmailVerification,
  sendPasswordResetEmail, signInWithEmailAndPassword, signInWithPopup, signOut, updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  addDoc, collection, doc, getFirestore, limit, onSnapshot, orderBy, query,
  runTransaction, serverTimestamp, where
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { firebaseServices } from './firebase-services.js';

export async function connectCampus(onUserChanged) {
  const { app, auth } = await firebaseServices();
  const db = getFirestore(app);
  const teams = collection(db, 'campusTeams');
  const events = collection(db, 'campusEvents');
  onIdTokenChanged(auth, onUserChanged);
  await auth.authStateReady();

  return {
    signIn: (email, password) => signInWithEmailAndPassword(auth, email, password),
    signInWithGoogle: () => signInWithPopup(auth, new GoogleAuthProvider()),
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
      return onSnapshot(query(teams, orderBy('createdAt', 'desc'), limit(100)), snapshot => {
        onData(snapshot.docs.map(item => ({ ...item.data(), id: item.id })));
      }, onError);
    },
    watchEvents(onData, onError) {
      return onSnapshot(query(events, where('published', '==', true), limit(150)), snapshot => {
        onData(snapshot.docs.map(item => ({ ...item.data(), id: item.id })));
      }, onError);
    },
    async createTeam(team) {
      const user = auth.currentUser;
      await addDoc(teams, {
        ...team, ownerUid: user.uid, leader: user.displayName,
        memberIds: [user.uid], createdAt: serverTimestamp()
      });
    },
    joinTeam(teamId) {
      const uid = auth.currentUser.uid;
      return runTransaction(db, async transaction => {
        const target = doc(teams, teamId);
        const snapshot = await transaction.get(target);
        if (!snapshot.exists()) return 'missing';
        const { memberIds, max } = snapshot.data();
        if (memberIds.includes(uid)) return 'joined';
        if (memberIds.length >= max) return 'full';
        transaction.update(target, { memberIds: [...memberIds, uid] });
        return 'joined';
      });
    }
  };
}
