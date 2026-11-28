import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Android shell for the pilot build.
 *
 * `webDir` is the ordinary Vite output, so the app ships its own UI and still
 * opens when the laptop running the API is asleep. `androidScheme: 'http'` keeps
 * the WebView's own origin at `http://localhost`; with the default `https` scheme
 * every call to the LAN API would be blocked as mixed content.
 */
const config: CapacitorConfig = {
  appId: 'app.safepath.mobile',
  appName: 'SafePath',
  webDir: 'dist',
  server: {
    androidScheme: 'http',
  },
  android: {
    allowMixedContent: true,
  },
};

export default config;
