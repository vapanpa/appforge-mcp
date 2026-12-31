/**
 * Well-known third-party SDKs: what they are usually for and what data they
 * usually collect. A match is a starting point that the developer confirms,
 * never an answer written to Apple on its own.
 */

export type SdkKind = 'ai' | 'analytics' | 'ads' | 'crash' | 'purchases' | 'auth' | 'backend' | 'messaging';

interface SdkEntry {
  name: string;
  kind: SdkKind;
  /** npm package names, npm scopes ending in "/", or CocoaPods names. */
  match: string[];
  purpose: string;
  dataTypes: string[];
  linkedToUser: boolean;
  usedForTracking: boolean;
}

export interface SdkMatch extends Omit<SdkEntry, 'match'> {
  package: string;
}

const TABLE: SdkEntry[] = [
  { name: 'OpenAI', kind: 'ai', match: ['openai', 'OpenAI'], purpose: 'Generates or analyses content with OpenAI models', dataTypes: ['Other User Content'], linkedToUser: false, usedForTracking: false },
  { name: 'Anthropic (Claude)', kind: 'ai', match: ['@anthropic-ai/sdk', '@anthropic-ai/'], purpose: 'Generates or analyses content with Claude models', dataTypes: ['Other User Content'], linkedToUser: false, usedForTracking: false },
  { name: 'Google Gemini', kind: 'ai', match: ['@google/generative-ai', '@google/genai', 'GoogleGenerativeAI'], purpose: 'Generates or analyses content with Gemini models', dataTypes: ['Other User Content'], linkedToUser: false, usedForTracking: false },
  { name: 'ElevenLabs', kind: 'ai', match: ['elevenlabs', '@elevenlabs/'], purpose: 'Generates speech or audio', dataTypes: ['Other User Content', 'Audio Data'], linkedToUser: false, usedForTracking: false },
  { name: 'Replicate', kind: 'ai', match: ['replicate'], purpose: 'Runs hosted AI models', dataTypes: ['Other User Content'], linkedToUser: false, usedForTracking: false },
  { name: 'PostHog', kind: 'analytics', match: ['posthog-react-native', 'posthog-js', 'PostHog'], purpose: 'Product analytics', dataTypes: ['Product Interaction', 'Device ID'], linkedToUser: false, usedForTracking: false },
  { name: 'Amplitude', kind: 'analytics', match: ['@amplitude/', 'Amplitude', 'AmplitudeSwift'], purpose: 'Product analytics', dataTypes: ['Product Interaction', 'Device ID'], linkedToUser: false, usedForTracking: false },
  { name: 'Mixpanel', kind: 'analytics', match: ['mixpanel-react-native', 'Mixpanel', 'Mixpanel-swift'], purpose: 'Product analytics', dataTypes: ['Product Interaction', 'Device ID'], linkedToUser: false, usedForTracking: false },
  { name: 'Segment', kind: 'analytics', match: ['@segment/', 'Segment'], purpose: 'Sends analytics events to other tools', dataTypes: ['Product Interaction', 'Device ID'], linkedToUser: false, usedForTracking: false },
  { name: 'Firebase Analytics', kind: 'analytics', match: ['@react-native-firebase/analytics', 'FirebaseAnalytics', 'Firebase/Analytics'], purpose: 'Product analytics', dataTypes: ['Product Interaction', 'Device ID'], linkedToUser: false, usedForTracking: false },
  { name: 'Firebase Crashlytics', kind: 'crash', match: ['@react-native-firebase/crashlytics', 'FirebaseCrashlytics', 'Firebase/Crashlytics'], purpose: 'Crash reporting', dataTypes: ['Crash Data', 'Device ID'], linkedToUser: false, usedForTracking: false },
  { name: 'Sentry', kind: 'crash', match: ['@sentry/react-native', '@sentry/', 'sentry-expo', 'Sentry'], purpose: 'Crash and error reporting', dataTypes: ['Crash Data', 'Performance Data'], linkedToUser: false, usedForTracking: false },
  { name: 'Bugsnag', kind: 'crash', match: ['@bugsnag/', 'Bugsnag'], purpose: 'Crash reporting', dataTypes: ['Crash Data'], linkedToUser: false, usedForTracking: false },
  { name: 'Google AdMob', kind: 'ads', match: ['react-native-google-mobile-ads', 'expo-ads-admob', 'Google-Mobile-Ads-SDK'], purpose: 'Shows ads', dataTypes: ['Advertising Data', 'Device ID', 'Coarse Location', 'Product Interaction'], linkedToUser: false, usedForTracking: true },
  { name: 'Meta (Facebook) SDK', kind: 'ads', match: ['react-native-fbsdk-next', 'FBSDKCoreKit', 'FacebookCore'], purpose: 'Ad measurement and Facebook login', dataTypes: ['Advertising Data', 'Device ID', 'Product Interaction'], linkedToUser: true, usedForTracking: true },
  { name: 'AppLovin', kind: 'ads', match: ['react-native-applovin-max', 'AppLovinSDK'], purpose: 'Shows ads', dataTypes: ['Advertising Data', 'Device ID', 'Product Interaction'], linkedToUser: false, usedForTracking: true },
  { name: 'Unity Ads', kind: 'ads', match: ['UnityAds'], purpose: 'Shows ads', dataTypes: ['Advertising Data', 'Device ID'], linkedToUser: false, usedForTracking: true },
  { name: 'RevenueCat', kind: 'purchases', match: ['react-native-purchases', 'RevenueCat', 'Purchases'], purpose: 'Manages in-app purchases and subscriptions', dataTypes: ['Purchase History', 'User ID'], linkedToUser: true, usedForTracking: false },
  { name: 'Adapty', kind: 'purchases', match: ['react-native-adapty', 'Adapty'], purpose: 'Manages in-app purchases and subscriptions', dataTypes: ['Purchase History', 'User ID'], linkedToUser: true, usedForTracking: false },
  { name: 'Supabase', kind: 'backend', match: ['@supabase/supabase-js', '@supabase/', 'Supabase'], purpose: 'Database, sign-in and storage', dataTypes: ['User ID', 'Email Address'], linkedToUser: true, usedForTracking: false },
  { name: 'Firebase Authentication', kind: 'auth', match: ['@react-native-firebase/auth', 'FirebaseAuth', 'Firebase/Auth'], purpose: 'Sign-in', dataTypes: ['User ID', 'Email Address'], linkedToUser: true, usedForTracking: false },
  { name: 'Firebase (web SDK)', kind: 'backend', match: ['firebase'], purpose: 'Database, sign-in or analytics, depending on the parts used', dataTypes: ['User ID'], linkedToUser: true, usedForTracking: false },
  { name: 'Clerk', kind: 'auth', match: ['@clerk/'], purpose: 'Sign-in', dataTypes: ['User ID', 'Email Address', 'Name'], linkedToUser: true, usedForTracking: false },
  { name: 'Auth0', kind: 'auth', match: ['react-native-auth0', 'Auth0'], purpose: 'Sign-in', dataTypes: ['User ID', 'Email Address'], linkedToUser: true, usedForTracking: false },
  { name: 'OneSignal', kind: 'messaging', match: ['react-native-onesignal', 'onesignal-expo-plugin', 'OneSignalXCFramework', 'OneSignal'], purpose: 'Push notifications', dataTypes: ['Device ID', 'Product Interaction'], linkedToUser: false, usedForTracking: false },
  { name: 'Intercom', kind: 'messaging', match: ['@intercom/intercom-react-native', 'Intercom'], purpose: 'Customer support chat', dataTypes: ['Customer Support', 'User ID', 'Email Address'], linkedToUser: true, usedForTracking: false },
  { name: 'AppsFlyer', kind: 'analytics', match: ['react-native-appsflyer', 'AppsFlyerFramework'], purpose: 'Install attribution', dataTypes: ['Device ID', 'Advertising Data', 'Product Interaction'], linkedToUser: false, usedForTracking: true },
  { name: 'Adjust', kind: 'analytics', match: ['react-native-adjust', 'Adjust'], purpose: 'Install attribution', dataTypes: ['Device ID', 'Advertising Data', 'Product Interaction'], linkedToUser: false, usedForTracking: true },
];

function matches(entry: SdkEntry, pkg: string): boolean {
  return entry.match.some((m) => (m.endsWith('/') ? pkg.startsWith(m) : pkg === m));
}

/** Known SDKs among the given package or pod names, one result per SDK, in the order found. */
export function matchSdks(packages: string[]): SdkMatch[] {
  const found: SdkMatch[] = [];
  for (const pkg of packages) {
    // An exact name beats a scope: "@react-native-firebase/analytics" is Analytics, not a scope match.
    const entry = TABLE.find((e) => e.match.includes(pkg)) ?? TABLE.find((e) => matches(e, pkg));
    if (!entry || found.some((f) => f.name === entry.name)) continue;
    const { match: _match, ...rest } = entry;
    found.push({ ...rest, package: pkg });
  }
  return found;
}
