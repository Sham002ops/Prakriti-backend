-- Milestone 7.1 (M1): Additive Identity, Doctor Verification, Clinics & Audit Logs
-- Safe for existing USER and ADMIN accounts; zero destructive operations.

-- 1. Extend Role enum backward-compatibly
ALTER TYPE "Role" ADD VALUE IF NOT EXISTS 'DOCTOR';

-- 2. Create DoctorVerificationStatus and ClinicRole enums
CREATE TYPE "DoctorVerificationStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED', 'SUSPENDED');
CREATE TYPE "ClinicRole" AS ENUM ('OWNER', 'PRACTITIONER', 'STAFF');

-- 3. Create doctor_profiles table
CREATE TABLE "doctor_profiles" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "full_name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "qualification" VARCHAR(160) NOT NULL,
    "specialization" VARCHAR(160) NOT NULL,
    "registration_number" VARCHAR(100) NOT NULL,
    "registration_authority" VARCHAR(160) NOT NULL,
    "clinic_name" VARCHAR(160) NOT NULL,
    "bio" TEXT,
    "verification_status" "DoctorVerificationStatus" NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "doctor_profiles_pkey" PRIMARY KEY ("id")
);

-- 4. Create clinics table
CREATE TABLE "clinics" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clinics_pkey" PRIMARY KEY ("id")
);

-- 5. Create clinic_memberships table
CREATE TABLE "clinic_memberships" (
    "id" TEXT NOT NULL,
    "clinic_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "clinic_role" "ClinicRole" NOT NULL DEFAULT 'OWNER',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "clinic_memberships_pkey" PRIMARY KEY ("id")
);

-- 6. Create audit_logs table
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "action" VARCHAR(100) NOT NULL,
    "resource_type" VARCHAR(80) NOT NULL,
    "resource_id" VARCHAR(120),
    "metadata" JSONB,
    "ip_address" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- 7. Indexes & Unique Constraints
CREATE UNIQUE INDEX "doctor_profiles_user_id_key" ON "doctor_profiles"("user_id");
CREATE INDEX "doctor_profiles_verification_status_idx" ON "doctor_profiles"("verification_status");
CREATE INDEX "doctor_profiles_registration_number_registration_authority_idx"
    ON "doctor_profiles"("registration_number", "registration_authority");

CREATE UNIQUE INDEX "clinics_owner_user_id_key" ON "clinics"("owner_user_id");

CREATE INDEX "clinic_memberships_user_id_active_idx" ON "clinic_memberships"("user_id", "active");
CREATE UNIQUE INDEX "clinic_memberships_clinic_id_user_id_key" ON "clinic_memberships"("clinic_id", "user_id");

CREATE INDEX "audit_logs_actor_user_id_created_at_idx" ON "audit_logs"("actor_user_id", "created_at" DESC);
CREATE INDEX "audit_logs_resource_type_resource_id_idx" ON "audit_logs"("resource_type", "resource_id");
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs"("action", "created_at" DESC);

-- 8. Foreign Keys
ALTER TABLE "doctor_profiles" ADD CONSTRAINT "doctor_profiles_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "doctor_profiles" ADD CONSTRAINT "doctor_profiles_reviewed_by_id_fkey"
    FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "clinics" ADD CONSTRAINT "clinics_owner_user_id_fkey"
    FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "clinic_memberships" ADD CONSTRAINT "clinic_memberships_clinic_id_fkey"
    FOREIGN KEY ("clinic_id") REFERENCES "clinics"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "clinic_memberships" ADD CONSTRAINT "clinic_memberships_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_fkey"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 9. Enable Row Level Security (default-deny for Supabase Data API roles) and restrict public grants
ALTER TABLE public."doctor_profiles" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."clinics" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."clinic_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."audit_logs" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON TABLE public."doctor_profiles" FROM anon;
        REVOKE ALL ON TABLE public."clinics" FROM anon;
        REVOKE ALL ON TABLE public."clinic_memberships" FROM anon;
        REVOKE ALL ON TABLE public."audit_logs" FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON TABLE public."doctor_profiles" FROM authenticated;
        REVOKE ALL ON TABLE public."clinics" FROM authenticated;
        REVOKE ALL ON TABLE public."clinic_memberships" FROM authenticated;
        REVOKE ALL ON TABLE public."audit_logs" FROM authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'PUBLIC') THEN
        REVOKE ALL ON TABLE public."doctor_profiles" FROM PUBLIC;
        REVOKE ALL ON TABLE public."clinics" FROM PUBLIC;
        REVOKE ALL ON TABLE public."clinic_memberships" FROM PUBLIC;
        REVOKE ALL ON TABLE public."audit_logs" FROM PUBLIC;
    END IF;
END $$;
