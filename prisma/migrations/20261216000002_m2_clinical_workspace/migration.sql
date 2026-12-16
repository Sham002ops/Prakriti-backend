-- Milestone 7.2 (M2): Additive Clinical Workspace, Patient Management, Consent, Consultations, Notes, Appointments & Follow-Ups
-- Strictly additive: zero DROP/ALTER on existing tables; zero impact on deployed main branch.

-- 1. Create M2 Enums
CREATE TYPE "RelationshipStatus" AS ENUM ('ACTIVE', 'REVOKED');
CREATE TYPE "ConsentPurpose" AS ENUM ('CLINICAL_CARE', 'LINK_ACCOUNT');
CREATE TYPE "ConsultationStatus" AS ENUM ('DRAFT', 'COMPLETED');
CREATE TYPE "AppointmentStatus" AS ENUM ('SCHEDULED', 'COMPLETED', 'CANCELLED', 'NO_SHOW');
CREATE TYPE "FollowUpStatus" AS ENUM ('PENDING', 'COMPLETED', 'CANCELLED');

-- 2. Create patient_profiles
CREATE TABLE "patient_profiles" (
    "id" TEXT NOT NULL,
    "clinic_id" TEXT NOT NULL,
    "linked_user_id" TEXT,
    "full_name" VARCHAR(120) NOT NULL,
    "date_of_birth" DATE,
    "age" INTEGER,
    "gender" VARCHAR(40),
    "contact_number" VARCHAR(30),
    "email" VARCHAR(255),
    "occupation" VARCHAR(120),
    "general_notes" TEXT,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "patient_profiles_pkey" PRIMARY KEY ("id")
);

-- 3. Create doctor_patient_relationships
CREATE TABLE "doctor_patient_relationships" (
    "id" TEXT NOT NULL,
    "doctor_profile_id" TEXT NOT NULL,
    "patient_profile_id" TEXT NOT NULL,
    "clinic_id" TEXT NOT NULL,
    "status" "RelationshipStatus" NOT NULL DEFAULT 'ACTIVE',
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "doctor_patient_relationships_pkey" PRIMARY KEY ("id")
);

-- 4. Create consent_records
CREATE TABLE "consent_records" (
    "id" TEXT NOT NULL,
    "patient_profile_id" TEXT NOT NULL,
    "user_id" TEXT,
    "recorded_by_user_id" TEXT,
    "purpose" "ConsentPurpose" NOT NULL,
    "granted" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "granted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);

-- 5. Create consultations
CREATE TABLE "consultations" (
    "id" TEXT NOT NULL,
    "patient_profile_id" TEXT NOT NULL,
    "doctor_profile_id" TEXT NOT NULL,
    "clinic_id" TEXT NOT NULL,
    "consultation_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "chief_complaints" TEXT NOT NULL,
    "relevant_history" TEXT,
    "practitioner_observations" TEXT,
    "clinical_notes" TEXT,
    "recommendations" TEXT,
    "follow_up_date" TIMESTAMP(3),
    "status" "ConsultationStatus" NOT NULL DEFAULT 'DRAFT',
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "consultations_pkey" PRIMARY KEY ("id")
);

-- 6. Create clinical_notes
CREATE TABLE "clinical_notes" (
    "id" TEXT NOT NULL,
    "patient_profile_id" TEXT NOT NULL,
    "author_doctor_id" TEXT NOT NULL,
    "clinic_id" TEXT NOT NULL,
    "consultation_id" TEXT,
    "note_type" VARCHAR(30) NOT NULL DEFAULT 'GENERAL',
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clinical_notes_pkey" PRIMARY KEY ("id")
);

-- 7. Create appointments
CREATE TABLE "appointments" (
    "id" TEXT NOT NULL,
    "patient_profile_id" TEXT NOT NULL,
    "doctor_profile_id" TEXT NOT NULL,
    "clinic_id" TEXT NOT NULL,
    "scheduled_at" TIMESTAMP(3) NOT NULL,
    "duration_minutes" INTEGER NOT NULL DEFAULT 30,
    "reason" VARCHAR(255) NOT NULL,
    "notes" TEXT,
    "status" "AppointmentStatus" NOT NULL DEFAULT 'SCHEDULED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "appointments_pkey" PRIMARY KEY ("id")
);

-- 8. Create follow_ups
CREATE TABLE "follow_ups" (
    "id" TEXT NOT NULL,
    "patient_profile_id" TEXT NOT NULL,
    "doctor_profile_id" TEXT NOT NULL,
    "clinic_id" TEXT NOT NULL,
    "consultation_id" TEXT,
    "due_date" TIMESTAMP(3) NOT NULL,
    "instructions" TEXT NOT NULL,
    "status" "FollowUpStatus" NOT NULL DEFAULT 'PENDING',
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "follow_ups_pkey" PRIMARY KEY ("id")
);

-- 9. Indexes & Unique Constraints
CREATE UNIQUE INDEX "patient_profiles_linked_user_id_key" ON "patient_profiles"("linked_user_id");
CREATE INDEX "patient_profiles_clinic_id_archived_at_idx" ON "patient_profiles"("clinic_id", "archived_at");
CREATE INDEX "patient_profiles_clinic_id_full_name_idx" ON "patient_profiles"("clinic_id", "full_name");

CREATE INDEX "doctor_patient_relationships_clinic_id_status_idx" ON "doctor_patient_relationships"("clinic_id", "status");
CREATE UNIQUE INDEX "doctor_patient_relationships_doctor_profile_id_patient_prof_key" ON "doctor_patient_relationships"("doctor_profile_id", "patient_profile_id");

CREATE INDEX "consent_records_patient_profile_id_purpose_idx" ON "consent_records"("patient_profile_id", "purpose");

CREATE INDEX "consultations_clinic_id_doctor_profile_id_consultation_date_idx" ON "consultations"("clinic_id", "doctor_profile_id", "consultation_date" DESC);
CREATE INDEX "consultations_patient_profile_id_consultation_date_idx" ON "consultations"("patient_profile_id", "consultation_date" DESC);

CREATE INDEX "clinical_notes_patient_profile_id_created_at_idx" ON "clinical_notes"("patient_profile_id", "created_at" DESC);
CREATE INDEX "clinical_notes_clinic_id_author_doctor_id_idx" ON "clinical_notes"("clinic_id", "author_doctor_id");

CREATE INDEX "appointments_clinic_id_doctor_profile_id_scheduled_at_idx" ON "appointments"("clinic_id", "doctor_profile_id", "scheduled_at");
CREATE INDEX "appointments_patient_profile_id_scheduled_at_idx" ON "appointments"("patient_profile_id", "scheduled_at" DESC);

CREATE INDEX "follow_ups_clinic_id_doctor_profile_id_status_due_date_idx" ON "follow_ups"("clinic_id", "doctor_profile_id", "status", "due_date");
CREATE INDEX "follow_ups_patient_profile_id_due_date_idx" ON "follow_ups"("patient_profile_id", "due_date");

-- 10. Foreign Keys
ALTER TABLE "patient_profiles" ADD CONSTRAINT "patient_profiles_clinic_id_fkey"
    FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "patient_profiles" ADD CONSTRAINT "patient_profiles_linked_user_id_fkey"
    FOREIGN KEY ("linked_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "doctor_patient_relationships" ADD CONSTRAINT "doctor_patient_relationships_doctor_profile_id_fkey"
    FOREIGN KEY ("doctor_profile_id") REFERENCES "doctor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "doctor_patient_relationships" ADD CONSTRAINT "doctor_patient_relationships_patient_profile_id_fkey"
    FOREIGN KEY ("patient_profile_id") REFERENCES "patient_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "doctor_patient_relationships" ADD CONSTRAINT "doctor_patient_relationships_clinic_id_fkey"
    FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_patient_profile_id_fkey"
    FOREIGN KEY ("patient_profile_id") REFERENCES "patient_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_recorded_by_user_id_fkey"
    FOREIGN KEY ("recorded_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "consultations" ADD CONSTRAINT "consultations_patient_profile_id_fkey"
    FOREIGN KEY ("patient_profile_id") REFERENCES "patient_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_doctor_profile_id_fkey"
    FOREIGN KEY ("doctor_profile_id") REFERENCES "doctor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "consultations" ADD CONSTRAINT "consultations_clinic_id_fkey"
    FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "clinical_notes" ADD CONSTRAINT "clinical_notes_patient_profile_id_fkey"
    FOREIGN KEY ("patient_profile_id") REFERENCES "patient_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clinical_notes" ADD CONSTRAINT "clinical_notes_author_doctor_id_fkey"
    FOREIGN KEY ("author_doctor_id") REFERENCES "doctor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clinical_notes" ADD CONSTRAINT "clinical_notes_clinic_id_fkey"
    FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "clinical_notes" ADD CONSTRAINT "clinical_notes_consultation_id_fkey"
    FOREIGN KEY ("consultation_id") REFERENCES "consultations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "appointments" ADD CONSTRAINT "appointments_patient_profile_id_fkey"
    FOREIGN KEY ("patient_profile_id") REFERENCES "patient_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_doctor_profile_id_fkey"
    FOREIGN KEY ("doctor_profile_id") REFERENCES "doctor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_clinic_id_fkey"
    FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_patient_profile_id_fkey"
    FOREIGN KEY ("patient_profile_id") REFERENCES "patient_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_doctor_profile_id_fkey"
    FOREIGN KEY ("doctor_profile_id") REFERENCES "doctor_profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_clinic_id_fkey"
    FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "follow_ups" ADD CONSTRAINT "follow_ups_consultation_id_fkey"
    FOREIGN KEY ("consultation_id") REFERENCES "consultations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 11. Enable Row Level Security (default-deny for Supabase Data API roles) and restrict public grants
ALTER TABLE public."patient_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."doctor_patient_relationships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."consent_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."consultations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."clinical_notes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."appointments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."follow_ups" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    tbl TEXT;
    tbls TEXT[] := ARRAY[
        'patient_profiles',
        'doctor_patient_relationships',
        'consent_records',
        'consultations',
        'clinical_notes',
        'appointments',
        'follow_ups'
    ];
BEGIN
    FOREACH tbl IN ARRAY tbls LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl);
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', tbl);
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'PUBLIC') THEN
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
        END IF;
    END LOOP;
END $$;
