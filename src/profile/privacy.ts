/** Apple's App Privacy vocabulary, in the order of the form in App Store Connect. */

export const DATA_CATEGORIES: Record<string, string[]> = {
  'Contact Info': ['Name', 'Email Address', 'Phone Number', 'Physical Address', 'Other User Contact Info'],
  'Health & Fitness': ['Health', 'Fitness'],
  'Financial Info': ['Payment Info', 'Credit Info', 'Other Financial Info'],
  Location: ['Precise Location', 'Coarse Location'],
  'Sensitive Info': ['Sensitive Info'],
  Contacts: ['Contacts'],
  'User Content': ['Emails or Text Messages', 'Photos or Videos', 'Audio Data', 'Gameplay Content', 'Customer Support', 'Other User Content'],
  'Browsing History': ['Browsing History'],
  'Search History': ['Search History'],
  Identifiers: ['User ID', 'Device ID'],
  Purchases: ['Purchase History'],
  'Usage Data': ['Product Interaction', 'Advertising Data', 'Other Usage Data'],
  Diagnostics: ['Crash Data', 'Performance Data', 'Other Diagnostic Data'],
  Surroundings: ['Environment Scanning'],
  Body: ['Hands', 'Head'],
  'Other Data': ['Other Data Types'],
};

export const DATA_TYPES: string[] = Object.values(DATA_CATEGORIES).flat();

export const PURPOSES = [
  'Third-Party Advertising',
  "Developer's Advertising or Marketing",
  'Analytics',
  'Product Personalization',
  'App Functionality',
  'Other Purposes',
];

export function categoryOf(dataType: string): string {
  return Object.entries(DATA_CATEGORIES).find(([, types]) => types.includes(dataType))?.[0] ?? 'Other Data';
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** "NSPrivacyCollectedDataTypeCrashData" to "Crash Data". */
export function dataTypeFromManifest(value: string): string | undefined {
  const tail = norm(value.replace(/^NSPrivacyCollectedDataType/, ''));
  return DATA_TYPES.find((t) => norm(t) === tail);
}

/** "NSPrivacyCollectedDataTypePurposeAppFunctionality" to "App Functionality". */
export function purposeFromManifest(value: string): string | undefined {
  const tail = norm(value.replace(/^NSPrivacyCollectedDataTypePurpose/, ''));
  if (tail === 'developeradvertising') return "Developer's Advertising or Marketing";
  if (tail === 'other') return 'Other Purposes';
  return PURPOSES.find((p) => norm(p) === tail);
}
