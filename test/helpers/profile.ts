import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, saveConfig } from '../../src/core/config.js';
import type { Deps } from '../../src/core/deps.js';
import { confirmGroup, GROUPS, parseProfile, type Profile } from '../../src/profile/schema.js';
import { tempDir } from './deps.js';

export const FULL_AGE_RATING = {
  advertising: false, alcoholTobaccoOrDrugUseOrReferences: 'NONE', contests: 'NONE', gambling: false, gamblingSimulated: 'NONE',
  gunsOrOtherWeapons: 'NONE', healthOrWellnessTopics: false, lootBox: false, medicalOrTreatmentInformation: 'NONE',
  messagingAndChat: false, parentalControls: false, profanityOrCrudeHumor: 'NONE', ageAssurance: false,
  sexualContentGraphicAndNudity: 'NONE', sexualContentOrNudity: 'NONE', socialMedia: false, socialMediaAgeRestricted: false,
  horrorOrFearThemes: 'NONE', matureOrSuggestiveThemes: 'NONE', unrestrictedWebAccess: false, userGeneratedContent: false,
  violenceCartoonOrFantasy: 'NONE', violenceRealisticProlongedGraphicOrSadistic: 'NONE', violenceRealistic: 'NONE',
};

/** A complete, confirmed profile for a word game with one AI service and one analytics SDK. */
export function fullProfile(over: Record<string, unknown> = {}): Profile {
  let profile = parseProfile({
    version: 1,
    bundleId: 'com.example.lettra',
    name: 'Lettra',
    primaryLocale: 'en-GB',
    about: {
      summary: 'Lettra is a daily word game. Players guess a hidden word in six tries.',
      features: [{ name: 'Daily puzzle', how: 'Opens on launch. Type a word and press Enter.' }],
    },
    signIn: { required: false },
    aiServices: [{ name: 'Anthropic (Claude)', purpose: 'Writes a hint for the daily word', dataSent: 'The letters guessed so far. No account or device details.', dataTypes: ['Gameplay Content'] }],
    services: [{ name: 'PostHog', purpose: 'Product analytics', dataTypes: ['Product Interaction'], purposes: ['Analytics'], linkedToUser: false, usedForTracking: false }],
    encryption: { usesNonExemptEncryption: false, reason: 'Only standard HTTPS' },
    ageRating: FULL_AGE_RATING,
    contentRights: 'DOES_NOT_USE_THIRD_PARTY_CONTENT',
    release: 'manual',
    testflight: { whatToTest: 'Play today\'s puzzle and share your result.', feedbackEmail: 'feedback@example.com' },
    ...over,
  }, 'test');
  for (const g of GROUPS) profile = confirmGroup(profile, g);
  return profile;
}

/** Writes a profile into a new temp project folder and returns the folder. */
export function projectWith(profile: Profile | Record<string, unknown>): string {
  const dir = join(tempDir(), 'app');
  mkdirSync(dir);
  writeFileSync(join(dir, 'appforge.json'), JSON.stringify(profile, null, 2));
  return dir;
}

export function withContact(deps: Deps): Deps {
  saveConfig(deps, { ...loadConfig(deps), contact: { firstName: 'Vee', lastName: 'Tester', phone: '+44 20 7946 0000', email: 'review@example.com' } });
  return deps;
}
