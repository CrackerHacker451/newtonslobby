import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth } from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

const APP_PROJECT_ID = 'uni-link-b7f2c';
let services;

async function initializeServices() {
  const response = await fetch('/__/firebase/init.json');
  const isJson = response.headers.get('content-type')?.includes('application/json');
  const config = response.ok && isJson ? await response.json() : null;
  if (!config?.projectId || !config?.apiKey || !config?.appId) {
    throw new Error('Firebase Hosting configuration is unavailable.');
  }
  const localDemo = ['localhost', '127.0.0.1'].includes(location.hostname) && config.projectId.startsWith('demo-');
  if (config.projectId !== APP_PROJECT_ID && !localDemo) {
    throw Object.assign(new Error('This site is connected to a different Firebase project.'), { code: 'campus/wrong-project' });
  }
  if (location.protocol === 'https:') {
    // Use the Hosting domain that served the config for Firebase's OAuth helper.
    config.authDomain = location.host;
  }
  const app = initializeApp(config);
  return { app, auth: getAuth(app) };
}

export function firebaseServices() {
  services ??= initializeServices().catch(error => {
    services = null;
    throw error;
  });
  return services;
}
