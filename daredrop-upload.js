import { getStorage, ref, uploadBytesResumable } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-storage.js";
import { firebaseServices } from './firebase-services.js';

export async function uploadChallengeVideo({ file, contentType, dareId, entryId, signal, onProgress }) {
  const { auth, app } = await firebaseServices();
  await auth.authStateReady();
  signal.throwIfAborted();
  const user = auth.currentUser;
  if (!user?.emailVerified) {
    throw Object.assign(new Error('A verified email address is required.'), { code: 'daredrop/sign-in-required' });
  }

  const storage = getStorage(app);
  storage.maxUploadRetryTime = 60_000;
  const destination = ref(storage, `daredrop-entries/${user.uid}/${dareId}/${entryId}`);
  const task = uploadBytesResumable(destination, file, { contentType, contentDisposition: 'attachment' });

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
