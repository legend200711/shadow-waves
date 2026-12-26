/**
 * android-app.js — is LEGENDS open inside its Android app (android/)?
 *
 * Google Play doesn't allow selling coins there through another payment service, so the app neither sells coins
 * nor says where to buy them. The website in a browser is not affected. Coins somebody has work everywhere.
 *
 * Android names the app that opened the page as the referrer of its first page. sessionStorage belongs to that
 * one window, so the same phone's browser never counts as the app.
 */
import { GIFTING_OPEN } from '../../shared/gift-catalog.js';
import { EMULATOR } from './config.js';

const APP = 'android-app://online.waveshadownexussocial.legends', KEY = 'legends.androidApp';
let inApp = document.referrer === APP || document.referrer.startsWith(`${APP}/`);
try { if (inApp) sessionStorage.setItem(KEY, '1'); else inApp = sessionStorage.getItem(KEY) === '1'; } catch { /* this page only */ }

export const inAndroidApp = () => inApp;
/** Gifts can be sent for coins (shared/gift-catalog.js); while closed, no gift button shows anywhere. The local tests open it to check that gifts still work. */
export const giftingOpen = () => GIFTING_OPEN || (EMULATOR && localStorage.getItem('legends.test.giftingOpen') === '1');
export const canBuyCoins = () => giftingOpen() && !inApp;
