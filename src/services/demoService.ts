import crypto from 'crypto';
import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { AppError } from '../middleware/errorHandler';
import { hashPassword, signAccessToken } from './authService';
import { closeUserWebSockets } from '../ws/wsServer';

export type DemoRole = 'patient' | 'doctor';

const CLEANUP_THROTTLE_MS = 5 * 60 * 1000;
let lastCleanupAt = 0;

function addHours(base: Date, hours: number): Date {
  return new Date(base.getTime() + hours * 60 * 60 * 1000);
}

function addDays(base: Date, days: number, hour = 10, minute = 0): Date {
  const next = new Date(base);
  next.setDate(next.getDate() + days);
  next.setHours(hour, minute, 0, 0);
  return next;
}

/**
 * Deletes only explicitly flagged `isDemo = true` sessions and their isolated clinical/chat artifacts.
 * Never affects real user accounts (`isDemo = false`) or their clinics/records.
 */
export async function deleteDemoUsersByIds(demoUserIds: string[]): Promise<number> {
  if (demoUserIds.length === 0) return 0;

  const confirmedDemoUsers = await prisma.user.findMany({
    where: {
      id: { in: demoUserIds },
      isDemo: true,
    },
    select: {
      id: true,
      doctorProfile: { select: { id: true } },
      ownedClinics: { select: { id: true } },
    },
  });

  if (confirmedDemoUsers.length === 0) return 0;

  const userIds = confirmedDemoUsers.map((u) => u.id);
  const doctorProfileIds = confirmedDemoUsers
    .map((u) => u.doctorProfile?.id)
    .filter((id): id is string => Boolean(id));
  const clinicIds = confirmedDemoUsers.flatMap((u) => u.ownedClinics.map((c) => c.id));

  await prisma.$transaction(async (tx) => {
    if (clinicIds.length > 0 || doctorProfileIds.length > 0) {
      await tx.followUp.deleteMany({
        where: {
          OR: [
            ...(clinicIds.length > 0 ? [{ clinicId: { in: clinicIds } }] : []),
            ...(doctorProfileIds.length > 0
              ? [{ doctorProfileId: { in: doctorProfileIds } }]
              : []),
          ],
        },
      });
      await tx.appointment.deleteMany({
        where: {
          OR: [
            ...(clinicIds.length > 0 ? [{ clinicId: { in: clinicIds } }] : []),
            ...(doctorProfileIds.length > 0
              ? [{ doctorProfileId: { in: doctorProfileIds } }]
              : []),
          ],
        },
      });
      await tx.clinicalNote.deleteMany({
        where: {
          OR: [
            ...(clinicIds.length > 0 ? [{ clinicId: { in: clinicIds } }] : []),
            ...(doctorProfileIds.length > 0
              ? [{ authorDoctorId: { in: doctorProfileIds } }]
              : []),
          ],
        },
      });
      await tx.consultation.deleteMany({
        where: {
          OR: [
            ...(clinicIds.length > 0 ? [{ clinicId: { in: clinicIds } }] : []),
            ...(doctorProfileIds.length > 0
              ? [{ doctorProfileId: { in: doctorProfileIds } }]
              : []),
          ],
        },
      });
      await tx.consentRecord.deleteMany({
        where: {
          OR: [
            { recordedByUserId: { in: userIds } },
            ...(clinicIds.length > 0
              ? [{ patientProfile: { clinicId: { in: clinicIds } } }]
              : []),
          ],
        },
      });
      await tx.doctorPatientRelationship.deleteMany({
        where: {
          OR: [
            ...(clinicIds.length > 0 ? [{ clinicId: { in: clinicIds } }] : []),
            ...(doctorProfileIds.length > 0
              ? [{ doctorProfileId: { in: doctorProfileIds } }]
              : []),
          ],
        },
      });
      if (clinicIds.length > 0) {
        await tx.patientProfile.deleteMany({
          where: { clinicId: { in: clinicIds } },
        });
      }
    }

    await tx.clinicMembership.deleteMany({
      where: {
        OR: [
          { userId: { in: userIds } },
          ...(clinicIds.length > 0 ? [{ clinicId: { in: clinicIds } }] : []),
        ],
      },
    });
    if (clinicIds.length > 0) {
      await tx.clinic.deleteMany({ where: { id: { in: clinicIds } } });
    }
    await tx.auditLog.deleteMany({
      where: {
        OR: [
          { actorUserId: { in: userIds } },
          ...(doctorProfileIds.length > 0 ? [{ resourceId: { in: doctorProfileIds } }] : []),
        ],
      },
    });
    if (doctorProfileIds.length > 0) {
      await tx.doctorProfile.deleteMany({ where: { id: { in: doctorProfileIds } } });
    }

    const convs = await tx.conversation.findMany({
      where: { userId: { in: userIds } },
      select: { id: true },
    });
    const convIds = convs.map((c) => c.id);
    if (convIds.length > 0) {
      await tx.message.deleteMany({ where: { conversationId: { in: convIds } } });
      await tx.conversation.deleteMany({ where: { id: { in: convIds } } });
    }
    await tx.wsTicket.deleteMany({ where: { userId: { in: userIds } } });
    await tx.user.deleteMany({ where: { id: { in: userIds }, isDemo: true } });
  }, { timeout: 30_000, maxWait: 10_000 });

  return confirmedDemoUsers.length;
}

/**
 * Throttled, bounded cleanup for expired ephemeral demo sessions.
 * Safe in Render/Supabase without requiring a separate paid cron service.
 */
export async function cleanupExpiredDemoSessions(force = false): Promise<number> {
  const now = Date.now();
  if (!force && now - lastCleanupAt < CLEANUP_THROTTLE_MS) {
    return 0;
  }
  lastCleanupAt = now;

  const expired = await prisma.user.findMany({
    where: {
      isDemo: true,
      demoExpiresAt: { lt: new Date(now) },
    },
    select: { id: true },
    take: 10,
    orderBy: { demoExpiresAt: 'asc' },
  });

  if (expired.length === 0) return 0;
  return deleteDemoUsersByIds(expired.map((u) => u.id));
}

export async function revokeAndCleanupDemoSession(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, isDemo: true },
  });
  if (!user || !user.isDemo) {
    return;
  }

  closeUserWebSockets(userId, 'Demo session ended');
  await prisma.user
    .update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    })
    .catch(() => undefined);

  await deleteDemoUsersByIds([userId]);
}

async function seedDoctorDemoDataset(params: {
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
  userId: string;
  doctorProfileId: string;
  clinicId: string;
  now: Date;
}) {
  const { tx, userId, doctorProfileId, clinicId, now } = params;

  const fictionalPatients = [
    {
      fullName: 'Aarav Verma (Demo)',
      age: 34,
      gender: 'Male',
      contactNumber: '+91-90000-01001',
      email: 'aarav.verma@demo.prakriti.local',
      occupation: 'Architect',
      generalNotes: 'Reports irregular meal schedule during project deadlines; prefers warm home food.',
    },
    {
      fullName: 'Meera Deshmukh (Demo)',
      age: 29,
      gender: 'Female',
      contactNumber: '+91-90000-01002',
      email: 'meera.deshmukh@demo.prakriti.local',
      occupation: 'School Teacher',
      generalNotes: 'Tracks seasonal dryness and early-morning fatigue; regular brisk walks.',
    },
    {
      fullName: 'Rohan Joshi (Demo)',
      age: 42,
      gender: 'Male',
      contactNumber: '+91-90000-01003',
      email: 'rohan.joshi@demo.prakriti.local',
      occupation: 'Accountant',
      generalNotes: 'Sedentary desk schedule; seeks structured Dinacharya guidance.',
    },
    {
      fullName: 'Kavita Iyer (Demo)',
      age: 37,
      gender: 'Female',
      contactNumber: '+91-90000-01004',
      email: 'kavita.iyer@demo.prakriti.local',
      occupation: 'Classical Musician',
      generalNotes: 'Sensitive to spicy meals and late rehearsals.',
    },
    {
      fullName: 'Devansh Patel (Demo)',
      age: 26,
      gender: 'Male',
      contactNumber: '+91-90000-01005',
      email: 'devansh.patel@demo.prakriti.local',
      occupation: 'Product Designer',
      generalNotes: 'Frequent screen exposure late at night; variable sleep onset.',
    },
    {
      fullName: 'Sneha Kulkarni (Demo)',
      age: 45,
      gender: 'Female',
      contactNumber: '+91-90000-01006',
      email: 'sneha.kulkarni@demo.prakriti.local',
      occupation: 'Botanist',
      generalNotes: 'Balanced hydration habits; occasional stiffness in cooler mornings.',
    },
    {
      fullName: 'Vikram Menon (Demo)',
      age: 51,
      gender: 'Male',
      contactNumber: '+91-90000-01007',
      email: 'vikram.menon@demo.prakriti.local',
      occupation: 'Civil Engineer',
      generalNotes: 'Field travel twice weekly; aims to maintain digestive regularity.',
    },
    {
      fullName: 'Priya Sharma (Demo)',
      age: 31,
      gender: 'Female',
      contactNumber: '+91-90000-01008',
      email: 'priya.sharma@demo.prakriti.local',
      occupation: 'Librarian',
      generalNotes: 'Calm daily routine; mild post-lunch sluggishness in humid weather.',
    },
  ];

  const createdPatients = await tx.patientProfile.createManyAndReturn({
    data: fictionalPatients.map((p, i) => ({
      clinicId,
      ...p,
      createdAt: addDays(now, -(14 - i)),
    })),
    select: { id: true, fullName: true },
  });

  await tx.doctorPatientRelationship.createMany({
    data: createdPatients.map((patient) => ({
      doctorProfileId,
      patientProfileId: patient.id,
      clinicId,
      status: 'ACTIVE' as const,
    })),
  });

  await tx.consentRecord.createMany({
    data: createdPatients.map((patient) => ({
      patientProfileId: patient.id,
      recordedByUserId: userId,
      purpose: 'CLINICAL_CARE' as const,
      granted: true,
      notes: 'Fictional demo care profile (isolated session)',
    })),
  });

  // 5 consultations (4 COMPLETED, 1 DRAFT)
  const consultationsData = [
    {
      patientIdx: 0,
      daysOffset: -7,
      status: 'COMPLETED' as const,
      chiefComplaints: 'Irregular appetite, mild bloating after late dinners.',
      relevantHistory: 'High-workload sprints over past 6 weeks with skipped lunches.',
      practitionerObservations: 'Vishamagni pattern noted; dry tongue surface and light pulse character.',
      clinicalNotes: 'Reviewed meal timing regularity and warm hydration spacing.',
      recommendations: 'Consistent lunch window between 12:30–13:30; warm cooked meals.',
      followUpDate: addDays(now, 2, 10, 0),
    },
    {
      patientIdx: 1,
      daysOffset: -5,
      status: 'COMPLETED' as const,
      chiefComplaints: 'Early-morning fatigue and seasonal dry skin.',
      relevantHistory: 'Early classes from 7 AM; minimal evening wind-down routine.',
      practitionerObservations: 'Mild Vata-aggravation signs in skin dryness and sleep latency.',
      clinicalNotes: 'Educated on calming evening routine and warm sesame oil self-care.',
      recommendations: 'Fixed 10:15 PM sleep target and warm breakfast porridge.',
      followUpDate: addDays(now, -2, 10, 0),
    },
    {
      patientIdx: 2,
      daysOffset: -4,
      status: 'COMPLETED' as const,
      chiefComplaints: 'Post-meal heaviness and morning lethargy.',
      relevantHistory: '8–9 hours seated desk work; frequent iced beverages.',
      practitionerObservations: 'Mandagni tendency with mild Kapha sluggishness in morning hours.',
      clinicalNotes: 'Reviewed lighter dinner portions and morning brisk mobility.',
      recommendations: '25-minute morning walk before breakfast; avoid cold drinks.',
      followUpDate: addDays(now, 6, 11, 0),
    },
    {
      patientIdx: 3,
      daysOffset: -3,
      status: 'COMPLETED' as const,
      chiefComplaints: 'Mid-afternoon acidity discomfort after spicy meals.',
      relevantHistory: 'Evening performances with late spicy canteen food.',
      practitionerObservations: 'Tikshnagni signs with warm palms and sharp hunger cues.',
      clinicalNotes: 'Discussed cooling food choices and avoiding excess chili/caffeine.',
      recommendations: 'Gentle cooling spices (coriander, fennel); regular evening dinner by 8 PM.',
      followUpDate: addDays(now, -6, 10, 0),
    },
    {
      patientIdx: 4,
      daysOffset: -1,
      status: 'DRAFT' as const,
      chiefComplaints: 'Interrupted sleep and variable afternoon focus.',
      relevantHistory: 'Late-night UI design sessions until midnight.',
      practitionerObservations: 'Initial intake captured; awaiting full follow-up review.',
      clinicalNotes: 'Draft session awaiting sleep-log discussion.',
      recommendations: 'Digital sunset 45 minutes prior to bedtime.',
      followUpDate: null,
    },
  ];

  const createdConsultations = await tx.consultation.createManyAndReturn({
    data: consultationsData.map((c) => ({
      clinicId,
      patientProfileId: createdPatients[c.patientIdx].id,
      doctorProfileId,
      consultationDate: addDays(now, c.daysOffset, 11, 0),
      chiefComplaints: c.chiefComplaints,
      relevantHistory: c.relevantHistory,
      practitionerObservations: c.practitionerObservations,
      clinicalNotes: c.clinicalNotes,
      recommendations: c.recommendations,
      followUpDate: c.followUpDate,
      status: c.status,
    })),
    select: { id: true, patientProfileId: true },
  });

  const notesData = [
    {
      patientIdx: 0,
      consultationIdx: 0,
      noteType: 'VIKRITI' as const,
      content: 'Practitioner Vikriti observation: Vishamagni with variable bowel rhythm during travel.',
    },
    {
      patientIdx: 1,
      consultationIdx: 1,
      noteType: 'VIKRITI' as const,
      content: 'Practitioner Vikriti observation: Ruksha (dryness) elevation on forearms and scalp.',
    },
    {
      patientIdx: 2,
      consultationIdx: 2,
      noteType: 'EXAMINATION' as const,
      content: 'Tongue inspection: slight white morning coating; sluggish digestive awakening.',
    },
    {
      patientIdx: 3,
      consultationIdx: 3,
      noteType: 'VIKRITI' as const,
      content: 'Practitioner Vikriti observation: Pitta-dominant heat cues post-evening spice intake.',
    },
    {
      patientIdx: 5,
      consultationIdx: null,
      noteType: 'GENERAL' as const,
      content: 'Initial registration note: interested in seasonal Ritucharya dietary adjustments.',
    },
  ];

  await tx.clinicalNote.createMany({
    data: notesData.map((n) => ({
      patientProfileId: createdPatients[n.patientIdx].id,
      authorDoctorId: doctorProfileId,
      clinicId,
      consultationId: n.consultationIdx !== null ? createdConsultations[n.consultationIdx].id : null,
      noteType: n.noteType,
      content: n.content,
    })),
  });

  // 4 upcoming appointments (including 1 today) + 1 completed past appointment
  await tx.appointment.createMany({
    data: [
      {
        clinicId,
        patientProfileId: createdPatients[0].id,
        doctorProfileId,
        scheduledAt: addHours(now, 2),
        durationMinutes: 30,
        reason: 'Follow-up review on meal timing & Vishamagni progress',
        status: 'SCHEDULED',
      },
      {
        clinicId,
        patientProfileId: createdPatients[4].id,
        doctorProfileId,
        scheduledAt: addDays(now, 1, 10, 30),
        durationMinutes: 45,
        reason: 'Sleep hygiene and evening routine consultation completion',
        status: 'SCHEDULED',
      },
      {
        clinicId,
        patientProfileId: createdPatients[5].id,
        doctorProfileId,
        scheduledAt: addDays(now, 3, 14, 0),
        durationMinutes: 30,
        reason: 'Seasonal Ritucharya intake assessment',
        status: 'SCHEDULED',
      },
      {
        clinicId,
        patientProfileId: createdPatients[6].id,
        doctorProfileId,
        scheduledAt: addDays(now, 5, 11, 0),
        durationMinutes: 30,
        reason: 'Travel digestive routine check-in',
        status: 'SCHEDULED',
      },
      {
        clinicId,
        patientProfileId: createdPatients[1].id,
        doctorProfileId,
        scheduledAt: addDays(now, -5, 11, 0),
        durationMinutes: 30,
        reason: 'Initial Ayurvedic wellness intake',
        status: 'COMPLETED',
      },
    ],
  });

  // 3 pending follow-ups (1 overdue, 2 upcoming) + 2 completed follow-ups
  await tx.followUp.createMany({
    data: [
      {
        clinicId,
        patientProfileId: createdPatients[1].id,
        doctorProfileId,
        consultationId: createdConsultations[1].id,
        dueDate: addDays(now, -2, 10, 0),
        instructions: 'Review 7-day morning energy & evening oil routine adherence.',
        status: 'PENDING',
      },
      {
        clinicId,
        patientProfileId: createdPatients[0].id,
        doctorProfileId,
        consultationId: createdConsultations[0].id,
        dueDate: addDays(now, 2, 10, 0),
        instructions: 'Confirm consistent mid-day meal schedule and bloating reduction.',
        status: 'PENDING',
      },
      {
        clinicId,
        patientProfileId: createdPatients[2].id,
        doctorProfileId,
        consultationId: createdConsultations[2].id,
        dueDate: addDays(now, 6, 11, 0),
        instructions: 'Evaluate post-walk digestion regularity after 1 week.',
        status: 'PENDING',
      },
      {
        clinicId,
        patientProfileId: createdPatients[3].id,
        doctorProfileId,
        consultationId: createdConsultations[3].id,
        dueDate: addDays(now, -1, 10, 0),
        instructions: 'Check mid-afternoon comfort following cooling spice adjustments.',
        status: 'COMPLETED',
        completedAt: addDays(now, -1, 16, 0),
      },
      {
        clinicId,
        patientProfileId: createdPatients[7].id,
        doctorProfileId,
        consultationId: null,
        dueDate: addDays(now, -4, 15, 0),
        instructions: 'Initial hydration log check-in.',
        status: 'COMPLETED',
        completedAt: addDays(now, -4, 17, 0),
      },
    ],
  });
}

export async function createDemoSession(role: DemoRole) {
  await cleanupExpiredDemoSessions(false);

  const activeDemoCount = await prisma.user.count({
    where: {
      isDemo: true,
      demoExpiresAt: { gt: new Date() },
    },
  });

  if (activeDemoCount >= env.DEMO_ACTIVE_SESSION_CAP) {
    throw new AppError(
      429,
      'DEMO_CAPACITY_REACHED',
      'Demo capacity is temporarily busy. Please try again in a few minutes.'
    );
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + env.DEMO_SESSION_TTL_MINUTES * 60 * 1000);
  const suffix = crypto.randomBytes(5).toString('hex');
  const randomPasswordHash = await hashPassword(crypto.randomBytes(32).toString('hex'));

  if (role === 'patient') {
    const user = await prisma.user.create({
      data: {
        username: `demo_patient_${suffix}`,
        email: `demo_patient_${suffix}@demo.prakriti.local`,
        passwordHash: randomPasswordHash,
        role: 'USER',
        isDemo: true,
        demoExpiresAt: expiresAt,
      },
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        tokenVersion: true,
        isDemo: true,
        demoExpiresAt: true,
        demoAiMessagesUsed: true,
      },
    });

    const token = await signAccessToken({
      userId: user.id,
      role: user.role,
      tokenVersion: user.tokenVersion,
      expiresIn: `${env.DEMO_SESSION_TTL_MINUTES}m`,
      isDemo: true,
    });

    return {
      token,
      expiresInMinutes: env.DEMO_SESSION_TTL_MINUTES,
      demo: {
        isDemo: true,
        role: 'patient' as const,
        expiresAt: expiresAt.toISOString(),
        aiMessageLimit: env.DEMO_AI_MESSAGE_LIMIT,
        aiMessagesUsed: 0,
        aiMessagesRemaining: env.DEMO_AI_MESSAGE_LIMIT,
      },
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        role: user.role,
        fullName: 'Demo Patient',
        isDemo: true,
        demoExpiresAt: expiresAt.toISOString(),
        demoAiLimit: env.DEMO_AI_MESSAGE_LIMIT,
        demoAiUsed: 0,
      },
    };
  }

  // Doctor demo: create isolated verified practitioner + clinic + synthetic dataset in one transaction
  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        username: `demo_doctor_${suffix}`,
        email: `demo_doctor_${suffix}@demo.prakriti.local`,
        passwordHash: randomPasswordHash,
        role: 'DOCTOR',
        isDemo: true,
        demoExpiresAt: expiresAt,
      },
      select: {
        id: true,
        username: true,
        email: true,
        role: true,
        tokenVersion: true,
        isDemo: true,
        demoExpiresAt: true,
      },
    });

    const doctorProfile = await tx.doctorProfile.create({
      data: {
        userId: user.id,
        fullName: 'Dr. Ananya Kulkarni (Demo)',
        email: user.email,
        qualification: 'BAMS, MD (Ayurveda)',
        specialization: 'Kayachikitsa & Prakriti Parikshan',
        registrationNumber: `DEMO-${suffix.toUpperCase()}`,
        registrationAuthority: 'NCISM (Demo Showcase)',
        clinicName: 'Prana Demo Ayurveda Clinic',
        bio: 'Fictional practitioner profile seeded inside an isolated 60-minute demo workspace.',
        verificationStatus: 'VERIFIED',
        reviewedAt: now,
      },
      select: {
        id: true,
        fullName: true,
        verificationStatus: true,
        clinicName: true,
      },
    });

    const clinic = await tx.clinic.create({
      data: {
        name: 'Prana Demo Ayurveda Clinic',
        ownerUserId: user.id,
      },
      select: { id: true, name: true },
    });

    await tx.clinicMembership.create({
      data: {
        clinicId: clinic.id,
        userId: user.id,
        clinicRole: 'OWNER',
        active: true,
      },
    });

    await seedDoctorDemoDataset({
      tx,
      userId: user.id,
      doctorProfileId: doctorProfile.id,
      clinicId: clinic.id,
      now,
    });

    return { user, doctorProfile };
  }, { timeout: 30_000, maxWait: 10_000 });

  const token = await signAccessToken({
    userId: created.user.id,
    role: created.user.role,
    tokenVersion: created.user.tokenVersion,
    expiresIn: `${env.DEMO_SESSION_TTL_MINUTES}m`,
    isDemo: true,
  });

  return {
    token,
    expiresInMinutes: env.DEMO_SESSION_TTL_MINUTES,
    demo: {
      isDemo: true,
      role: 'doctor' as const,
      expiresAt: expiresAt.toISOString(),
      aiMessageLimit: env.DEMO_AI_MESSAGE_LIMIT,
      aiMessagesUsed: 0,
      aiMessagesRemaining: env.DEMO_AI_MESSAGE_LIMIT,
    },
    user: {
      id: created.user.id,
      username: created.user.username,
      email: created.user.email,
      role: created.user.role,
      doctorVerificationStatus: created.doctorProfile.verificationStatus,
      doctorProfileId: created.doctorProfile.id,
      fullName: created.doctorProfile.fullName,
      isDemo: true,
      demoExpiresAt: expiresAt.toISOString(),
      demoAiLimit: env.DEMO_AI_MESSAGE_LIMIT,
      demoAiUsed: 0,
    },
  };
}
