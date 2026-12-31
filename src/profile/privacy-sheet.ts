import { categoryOf, DATA_TYPES, PURPOSES } from './privacy.js';
import { fingerprint, type Profile } from './schema.js';

export interface PrivacyRow {
  category: string;
  dataType: string;
  purposes: string[];
  linkedToUser: boolean;
  usedForTracking: boolean;
  /** The services this answer comes from. */
  because: string[];
}

export interface PrivacySheet {
  collectsData: boolean;
  tracking: boolean;
  dataTypes: PrivacyRow[];
  /** Plain text, laid out in the order of the App Privacy form. */
  text: string;
}

function rows(profile: Profile): PrivacyRow[] {
  const byType = new Map<string, PrivacyRow>();
  for (const service of [...profile.aiServices, ...profile.services]) {
    for (const dataType of service.dataTypes) {
      const row = byType.get(dataType) ?? {
        category: categoryOf(dataType),
        dataType,
        purposes: [],
        linkedToUser: false,
        usedForTracking: false,
        because: [],
      };
      for (const p of service.purposes?.length ? service.purposes : ['App Functionality']) {
        if (!row.purposes.includes(p)) row.purposes.push(p);
      }
      row.linkedToUser ||= service.linkedToUser;
      row.usedForTracking ||= service.usedForTracking;
      if (!row.because.includes(service.name)) row.because.push(service.name);
      byType.set(dataType, row);
    }
  }
  return [...byType.values()]
    .map((r) => ({ ...r, purposes: PURPOSES.filter((p) => r.purposes.includes(p)) }))
    .sort((a, b) => DATA_TYPES.indexOf(a.dataType) - DATA_TYPES.indexOf(b.dataType));
}

const yesNo = (v: boolean) => (v ? 'Yes' : 'No');

export function buildPrivacySheet(profile: Profile): PrivacySheet {
  const dataTypes = rows(profile);
  const tracking = dataTypes.some((r) => r.usedForTracking);
  const lines = [
    `App Privacy answers for ${profile.name ?? profile.bundleId} (${profile.bundleId})`,
    'Enter these in App Store Connect under App Privacy, in this order.',
    '',
    `Do you or your third-party partners collect data from this app? ${yesNo(dataTypes.length > 0)}`,
  ];
  for (const r of dataTypes) {
    lines.push(
      '',
      `${r.category} > ${r.dataType}`,
      `  Used for: ${r.purposes.join(', ')}`,
      `  Linked to the user: ${yesNo(r.linkedToUser)}`,
      `  Used for tracking: ${yesNo(r.usedForTracking)}`,
      `  Because of: ${r.because.join(', ')}`,
    );
  }
  if (dataTypes.length > 0) {
    lines.push('', `Is any of this data used to track the user? ${yesNo(tracking)}`);
  }
  return { collectsData: dataTypes.length > 0, tracking, dataTypes, text: lines.join('\n') };
}

/** Changes only when the App Privacy answers would change. */
export function privacyHash(profile: Profile): string {
  return fingerprint(rows(profile).map(({ because: _because, ...answer }) => answer));
}
