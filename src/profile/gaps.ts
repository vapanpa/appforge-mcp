import { configPath, type Config } from '../core/config.js';
import type { Deps } from '../core/deps.js';
import { PROFILE_FILE } from './load.js';
import { getContact, getDemoPassword } from './private.js';
import { AGE_RATING_QUESTIONS, GROUPS, isConfirmed, type Group, type Profile } from './schema.js';

export type Destination = 'app-store' | 'testflight';

export interface Gap {
  what: string;
  where: string;
  neededFor: Destination[];
}

export interface Gaps {
  missing: Gap[];
  unconfirmed: Group[];
}

/** What is still needed before the profile can fill in a submission. */
export function profileGaps(profile: Profile, config: Config, deps: Deps): Gaps {
  const missing: Gap[] = [];
  const inProfile = (key: string) => `${key} in ${PROFILE_FILE}`;
  const both: Destination[] = ['app-store', 'testflight'];

  if (!profile.about.summary.trim()) {
    missing.push({ what: 'What the app does, in two or three sentences', where: inProfile('about.summary'), neededFor: ['app-store'] });
  }
  if (profile.about.features.length === 0) {
    missing.push({ what: 'How a reviewer reaches each main feature', where: inProfile('about.features'), neededFor: ['app-store'] });
  }
  if (profile.signIn.required === null) {
    missing.push({ what: 'Whether reviewers need to sign in', where: inProfile('signIn.required'), neededFor: both });
  } else if (profile.signIn.required && !profile.signIn.demoUsername) {
    missing.push({ what: 'The demo account username', where: inProfile('signIn.demoUsername'), neededFor: both });
  }
  for (const ai of profile.aiServices) {
    if (!ai.dataSent.trim()) {
      missing.push({ what: `What data ${ai.name} receives`, where: inProfile('aiServices[].dataSent'), neededFor: ['app-store'] });
    }
  }
  if (profile.encryption.usesNonExemptEncryption === null) {
    missing.push({ what: 'The export compliance answer', where: inProfile('encryption.usesNonExemptEncryption'), neededFor: both });
  }
  const unanswered = AGE_RATING_QUESTIONS.filter((q) => profile.ageRating[q] === undefined).length;
  if (unanswered > 0) {
    missing.push({
      what: `Age rating answers (${unanswered} of ${AGE_RATING_QUESTIONS.length} missing)`,
      where: inProfile('ageRating'),
      neededFor: ['app-store'],
    });
  }
  if (!profile.contentRights) {
    missing.push({ what: 'Whether the app uses third-party content', where: inProfile('contentRights'), neededFor: ['app-store'] });
  }
  if (!profile.testflight.whatToTest.trim()) {
    missing.push({ what: 'What testers should try', where: inProfile('testflight.whatToTest'), neededFor: ['testflight'] });
  }
  if (!getContact(config)) {
    missing.push({ what: 'The review contact (name, phone, email)', where: 'Run contact_set once; it is kept outside the project.', neededFor: both });
  }
  if (profile.signIn.required && !getDemoPassword(config, profile.bundleId)) {
    missing.push({
      what: 'The demo account password',
      where: `Type it by hand into ${configPath(deps)} as "demoPasswords": { "${profile.bundleId}": "..." }. No tool accepts it, so it never passes through a conversation.`,
      neededFor: both,
    });
  }
  return { missing, unconfirmed: GROUPS.filter((g) => !isConfirmed(profile, g)) };
}
