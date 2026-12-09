import '@fontsource/fraunces/600.css';
import '@fontsource/fraunces/700.css';
import '@fontsource/fraunces/400-italic.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import '@fontsource/ibm-plex-mono/700.css';
import '@fontsource/ibm-plex-sans-condensed/500.css';
import '@fontsource/ibm-plex-sans-condensed/600.css';
import './ui/styles.css';
import { App } from './ui/app';

// Canvas-drawn labels need the fonts before the first draw.
Promise.all([
  document.fonts.load('600 48px "IBM Plex Mono"'),
  document.fonts.load('700 48px "IBM Plex Mono"'),
]).catch(() => undefined).finally(() => new App(document.getElementById('app')!));
