import {
  createUserWithEmailAndPassword, getRedirectResult, GoogleAuthProvider, linkWithPopup, linkWithRedirect,
  onIdTokenChanged, sendEmailVerification, sendPasswordResetEmail, signInWithEmailAndPassword,
  signInWithPopup, signInWithRedirect, signOut, updateProfile
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import {
  collection, doc, getFirestore, limit, onSnapshot, query,
  runTransaction, serverTimestamp, setDoc, where
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";
import { firebaseServices } from './firebase-services.js';

export async function connectCampus(onUserChanged) {
  const { app, auth } = await firebaseServices();
  const db = getFirestore(app);
  const projects = collection(db, 'projects');
  const events = collection(db, 'campusEvents');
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
        if (project.members.length >= team.max) return 'full';
        transaction.update(target, { members: [...project.members, uid] });
        return 'joined';
      });
    }
  };
}

function toCampusTeam(snapshot) {
  const project = snapshot.data();
  if (typeof project.title !== 'string' || !project.title.trim() ||
      typeof project.ownerId !== 'string' || !project.ownerId ||
      !Array.isArray(project.members) || (typeof project.status === 'string' && project.status.toLowerCase() === 'completed')) {
    return null;
  }

  const memberIds = project.members.map(member => typeof member === 'string' ? member : member?.uid);
  if (memberIds.some(member => typeof member !== 'string' || !member)) return null;

  const skills = Array.isArray(project.skillsRequired)
    ? project.skillsRequired.filter(skill => typeof skill === 'string') : [];
  const text = value => typeof value === 'string' ? value : '';
  return {
    id: snapshot.id,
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
