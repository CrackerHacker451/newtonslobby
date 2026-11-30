import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getStorage, ref, uploadBytesResumable } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-storage.js";

let servicesPromise;
let signInPromise;

async function initializeUploadServices() {
  // Each Firebase Hosting domain serves the configuration for its own project.
  const response = await fetch('/__/firebase/init.json');
  const isJson = response.headers.get('content-type')?.includes('application/json');
  const config = response.ok && isJson ? await response.json() : null;
  if (!config?.projectId || !config?.storageBucket || !config?.apiKey) {
    throw Object.assign(new Error('DareDrop storage is not configured.'), { code: 'daredrop/unavailable' });
  }

  const app = initializeApp(config, 'daredrop-upload');
  const storage = getStorage(app);
  storage.maxUploadRetryTime = 60_000;
  return { auth: getAuth(app), storage };
}

function uploadServices() {
  servicesPromise ??= initializeUploadServices().catch(error => {
    servicesPromise = null;
    throw error;
  });
  return servicesPromise;
}

async function getUploadUser(auth) {
  await auth.authStateReady();
  if (auth.currentUser) return auth.currentUser;
  signInPromise ??= signInAnonymously(auth).finally(() => { signInPromise = null; });
  return (await signInPromise).user;
}

export async function uploadChallengeVideo({ file, contentType, dareId, entryId, signal, onProgress }) {
  const { auth, storage } = await uploadServices();
  signal.throwIfAborted();
  const user = await getUploadUser(auth);
  signal.throwIfAborted();

  const destination = ref(storage, `daredrop-entries/${user.uid}/${dareId}/${entryId}`);
  const task = uploadBytesResumable(destination, file, {
    contentType,
    contentDisposition: 'attachment'
  });

  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  const stopProgress = task.on('state_changed', snapshot => {
    onProgress(snapshot.bytesTransferred / snapshot.totalBytes);
  });

  try {
    await task;
  } finally {
    stopProgress();
    signal.removeEventListener('abort', cancel);
  }
}
