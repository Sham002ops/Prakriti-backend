import { Dosha, QuestionCategory } from '@prisma/client';

export interface SeedOption {
  optionText: string;
  dosha: Dosha;
  weight: number;
  displayOrder: number;
  isPlaceholder: boolean;
}

export interface SeedQuestion {
  id: number;
  section: QuestionCategory;
  parameter: string;
  questionText: string;
  displayOrder: number;
  clinicalReviewNote?: string;
  options: SeedOption[];
}

export const PRAKRITI_SEED_QUESTIONS: SeedQuestion[] = [
  {
    id: 1,
    section: 'DARSHAN',
    parameter: 'Shariram (Body Structure)',
    questionText: 'Select the characteristic that best matches Body Structure:',
    displayOrder: 1,
    options: [
      { optionText: 'Apachit shariram (Underdeveloped body)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Shariramadhya (Medium build)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Sanhat shariram (Compact body)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 2,
    section: 'DARSHAN',
    parameter: 'Avayavam (Body Parts)',
    questionText: 'Select the characteristic that best matches Body Parts:',
    displayOrder: 2,
    options: [
      { optionText: 'Bahu kandara, sira, pratanah (Prominent tendons/veins)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Shithil mridu sandhi mans (Loose soft joints and muscles)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Prithupina vaksh (Broad chest)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 3,
    section: 'DARSHAN',
    parameter: 'Dat (Teeth)',
    questionText: 'Select the characteristic that best matches Teeth:',
    displayOrder: 3,
    clinicalReviewNote: 'Kapha option uses nail trait as proxy; requires Ayurvedic clinician review.',
    options: [
      { optionText: 'Parush dashnam (Rough teeth)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Dant vishuddh varna (Clean colored teeth)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Dirgh nakhah (Long nails) — use Kapha trait from nails as proxy', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: true },
    ],
  },
  {
    id: 4,
    section: 'DARSHAN',
    parameter: 'Netram (Eyes)',
    questionText: 'Select the characteristic that best matches Eyes:',
    displayOrder: 4,
    options: [
      { optionText: 'Chal drishti (Moving gaze)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Tamra nayanam (Copper colored eyes)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Vishal/dirghakshah (Large/elongated eyes)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 5,
    section: 'DARSHAN',
    parameter: 'Twacha/Varnah (Skin/Complexion)',
    questionText: 'Select the characteristic that best matches Skin/Complexion:',
    displayOrder: 5,
    options: [
      { optionText: 'Parush ang (Rough limbs/skin)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Tejasvi (Radiant)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Susnigdh varnah (Very smooth complexion)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 6,
    section: 'DARSHAN',
    parameter: 'Kesh/Lom/Shmashruh (Hair/Body hair/Beard)',
    questionText: 'Select the characteristic that best matches Hair:',
    displayOrder: 6,
    options: [
      { optionText: 'Parush kesh (Rough hair)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Kshipra palityam (Early graying)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Ghan keshah (Thick hair)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 7,
    section: 'DARSHAN',
    parameter: 'Nakham (Nails)',
    questionText: 'Select the characteristic that best matches Nails:',
    displayOrder: 7,
    options: [
      { optionText: 'Parush nakh tanu ruksh (Rough, thin, dry nails)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Tamra nakham (Copper colored nails)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Dirgh nakhah (Long nails)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 8,
    section: 'DARSHAN',
    parameter: 'Sandhih (Joints)',
    questionText: 'Select the characteristic that best matches Joints:',
    displayOrder: 8,
    options: [
      { optionText: 'Satat sandhi shabd (Constant joint sounds)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Prashithil sandhi (Loose joints/ligaments)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Snigdha/shalishtha sandhi (Smooth/sticky joints)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 9,
    section: 'PRASHNA_FUNCTIONAL',
    parameter: 'Kshut (Appetite)',
    questionText: 'Select the characteristic that best matches Appetite:',
    displayOrder: 9,
    options: [
      { optionText: 'Bahu bhukam (Eats frequently)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Tikshna kshudhah (Sharp appetite)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Alpa kshutah (Low appetite)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 10,
    section: 'PRASHNA_FUNCTIONAL',
    parameter: 'Trit (Thirst)',
    questionText: 'Select the characteristic that best matches Thirst:',
    displayOrder: 10,
    clinicalReviewNote: 'Vata option contains placeholder wording; requires Ayurvedic clinician review.',
    options: [
      { optionText: '— Less defined for Vata; pick closest overall', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: true },
      { optionText: 'Pipasavantah (Thirsty, drinks a lot)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Alpa trishna (Low thirst)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 11,
    section: 'PRASHNA_FUNCTIONAL',
    parameter: 'Cheshta Gati (Movement/Activity)',
    questionText: 'Select the characteristic that best matches Movement/Activity:',
    displayOrder: 11,
    clinicalReviewNote: 'Pitta option is a neutral placeholder that still awards +1 Pitta; requires clinician review.',
    options: [
      { optionText: 'Chapal/Drut gati (Restless/Fast movement)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: '— Neutral option', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: true },
      { optionText: 'Mand cheshta (Slow activity, stable movement)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 12,
    section: 'PRASHNA_FUNCTIONAL',
    parameter: 'Vani/Swara (Speech/Voice)',
    questionText: 'Select the characteristic that best matches Speech/Voice:',
    displayOrder: 12,
    options: [
      { optionText: 'Kshamah/Jarjarah (Weak/broken)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Bhavy uccharah (Clear pronunciation)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Gambhir shabdah (Deep/pleasant voice)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 13,
    section: 'PRASHNA_FUNCTIONAL',
    parameter: 'Nidra (Sleep)',
    questionText: 'Select the characteristic that best matches Sleep:',
    displayOrder: 13,
    clinicalReviewNote: 'Pitta option is a neutral placeholder that still awards +1 Pitta; requires clinician review.',
    options: [
      { optionText: 'Alpa nidra (Less sleep)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: '— Neutral option', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: true },
      { optionText: 'Nidralu / likes sleep and drowsiness', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 14,
    section: 'PRASHNA_PSYCHOLOGICAL',
    parameter: 'Buddhih/Smriti (Intelligence/Memory)',
    questionText: 'Select the characteristic that best matches Intelligence/Memory:',
    displayOrder: 14,
    options: [
      { optionText: 'Quick to learn but poor memory / unstable mind', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Medhavi / Nipun mati (Intelligent, sharp mind)', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Smritiman / Dridh shastra mati (Good/firm memory)', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 15,
    section: 'PRASHNA_PSYCHOLOGICAL',
    parameter: 'Swabhav (Temperament)',
    questionText: 'Select the characteristic that best matches Temperament:',
    displayOrder: 15,
    options: [
      { optionText: 'Quick to change, quick to fear/anger (lability)', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Brave/honorable/clean but can get angry/jealous', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Gentle, tolerant, forgiving, stable', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 16,
    section: 'PRASHNA_PSYCHOLOGICAL',
    parameter: 'Sohadam (Friendship)',
    questionText: 'Select the characteristic that best matches Friendship:',
    displayOrder: 16,
    clinicalReviewNote: 'Pitta option is a neutral placeholder that still awards +1 Pitta; requires clinician review.',
    options: [
      { optionText: 'Fickle / unstable friendship', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: '— Neutral option', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: true },
      { optionText: 'Stable friends', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 17,
    section: 'PRASHNA_PSYCHOLOGICAL',
    parameter: 'Vikarah (Disease susceptibility)',
    questionText: 'Select the characteristic that best matches Disease susceptibility:',
    displayOrder: 17,
    options: [
      { optionText: 'Cold/trembling/stiffness common', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Skin/moles/pimples/freckles common', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Few diseases, slow to develop', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
  {
    id: 18,
    section: 'PRASHNA_PSYCHOLOGICAL',
    parameter: 'Anukatvam (Animal resemblance) — heuristic',
    questionText: 'Pick the closest resemblance (heuristic):',
    displayOrder: 18,
    clinicalReviewNote: 'Heuristic item; requires clinician review.',
    options: [
      { optionText: 'Shvanah/Kakah (Dog/Crow) — light, restless', dosha: 'VATA', weight: 1, displayOrder: 1, isPlaceholder: false },
      { optionText: 'Vyaghrah (Tiger) — sharp, intense', dosha: 'PITTA', weight: 1, displayOrder: 2, isPlaceholder: false },
      { optionText: 'Gajah (Elephant) — stable, robust', dosha: 'KAPHA', weight: 1, displayOrder: 3, isPlaceholder: false },
    ],
  },
];
