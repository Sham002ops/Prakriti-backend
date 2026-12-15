import 'dotenv/config';
import { prisma } from '../src/db/prisma';
import { PRAKRITI_SEED_QUESTIONS } from '../src/data/prakritiQuestions';

export async function seedQuestions(): Promise<number> {
  let count = 0;

  for (const q of PRAKRITI_SEED_QUESTIONS) {
    await prisma.$transaction(async (tx) => {
      await tx.question.upsert({
        where: { id: q.id },
        update: {
          section: q.section,
          parameter: q.parameter,
          questionText: q.questionText,
          displayOrder: q.displayOrder,
          clinicalReviewNote: q.clinicalReviewNote ?? null,
          active: true,
        },
        create: {
          id: q.id,
          section: q.section,
          parameter: q.parameter,
          questionText: q.questionText,
          displayOrder: q.displayOrder,
          clinicalReviewNote: q.clinicalReviewNote ?? null,
          active: true,
        },
      });

      for (const opt of q.options) {
        await tx.questionOption.upsert({
          where: {
            questionId_displayOrder: {
              questionId: q.id,
              displayOrder: opt.displayOrder,
            },
          },
          update: {
            optionText: opt.optionText,
            dosha: opt.dosha,
            weight: opt.weight,
            isPlaceholder: opt.isPlaceholder,
          },
          create: {
            questionId: q.id,
            optionText: opt.optionText,
            dosha: opt.dosha,
            weight: opt.weight,
            displayOrder: opt.displayOrder,
            isPlaceholder: opt.isPlaceholder,
          },
        });
      }
    });
    count += 1;
  }

  return count;
}

if (require.main === module) {
  seedQuestions()
    .then((count) => {
      console.log(`Seeded ${count} Prakriti questions cleanly.`);
    })
    .catch((err) => {
      console.error('Seed failed:', err);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
