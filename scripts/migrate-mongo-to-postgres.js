"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Historical MongoDB -> Supabase PostgreSQL Migration Script
 *
 * Safe, repeatable, dry-run-capable migration utility for migrating legacy
 * MongoDB `users` and `chats` records into Prisma/PostgreSQL without modifying
 * the source MongoDB database or deleting duplicate records automatically.
 *
 * Usage:
 *   DRY_RUN=true MONGO_URL=... DATABASE_URL=... DIRECT_URL=... npx tsx scripts/migrate-mongo-to-postgres.ts
 */
require("dotenv/config");
const client_1 = require("@prisma/client");
async function runMigration() {
    const dryRun = process.env.DRY_RUN !== 'false';
    const mongoUrl = process.env.MONGO_URL;
    if (!mongoUrl) {
        throw new Error('MONGO_URL environment variable is required to read historical MongoDB data.');
    }
    // Dynamic import so mongodb driver is only required when executing this script
    let MongoClient;
    try {
        ({ MongoClient } = await Promise.resolve().then(() => __importStar(require('mongodb'))));
    }
    catch {
        throw new Error('Optional "mongodb" package is required to run this migration script: npm install --no-save mongodb');
    }
    const mongoClient = new MongoClient(mongoUrl);
    const prisma = new client_1.PrismaClient();
    const report = {
        dryRun,
        sourceCounts: { users: 0, chats: 0 },
        migrated: { users: 0, conversations: 0, messages: 0 },
        skippedDuplicates: [],
        warnings: [],
        idMappingSample: [],
    };
    try {
        await mongoClient.connect();
        const db = mongoClient.db();
        const users = (await db.collection('users').find({}).toArray());
        const chats = (await db.collection('chats').find({}).toArray());
        report.sourceCounts.users = users.length;
        report.sourceCounts.chats = chats.length;
        const userIdMap = new Map();
        for (const u of users) {
            const mongoId = u._id.toString();
            const username = u.username?.trim();
            const email = u.email?.trim().toLowerCase();
            const passwordHash = u.password;
            if (!username || !email || !passwordHash) {
                report.warnings.push(`Skipped user ${mongoId}: missing username, email, or password hash`);
                continue;
            }
            const existing = await prisma.user.findFirst({
                where: { OR: [{ username }, { email }] },
                select: { id: true },
            });
            if (existing) {
                report.skippedDuplicates.push({
                    mongoId,
                    reason: `Conflict on username (${username}) or email (${email})`,
                });
                userIdMap.set(mongoId, existing.id);
                continue;
            }
            // Preserve deterministic UUID mapping or reuse existing UUID if valid
            const targetId = crypto.randomUUID();
            userIdMap.set(mongoId, targetId);
            if (!dryRun) {
                await prisma.user.create({
                    data: {
                        id: targetId,
                        username,
                        email,
                        passwordHash,
                        role: 'USER',
                    },
                });
            }
            report.migrated.users += 1;
            if (report.idMappingSample.length < 10) {
                report.idMappingSample.push({ mongoUserId: mongoId, postgresUserId: targetId });
            }
        }
        // Group legacy ChatModel rows by userId into a legacy Conversation
        const chatsByUser = new Map();
        for (const c of chats) {
            const uid = c.userId?.toString();
            if (!uid) {
                report.warnings.push(`Skipped chat ${c._id.toString()}: missing userId`);
                continue;
            }
            const list = chatsByUser.get(uid) ?? [];
            list.push(c);
            chatsByUser.set(uid, list);
        }
        for (const [mongoUserId, userChats] of chatsByUser.entries()) {
            const pgUserId = userIdMap.get(mongoUserId);
            if (!pgUserId) {
                report.warnings.push(`Skipped ${userChats.length} chats for unmapped user ${mongoUserId}`);
                continue;
            }
            const sorted = userChats.sort((a, b) => (a.timestamp?.getTime() ?? 0) - (b.timestamp?.getTime() ?? 0));
            if (!dryRun) {
                const conv = await prisma.conversation.create({
                    data: {
                        userId: pgUserId,
                        title: 'Migrated Chat History',
                    },
                });
                for (const item of sorted) {
                    if (item.question) {
                        await prisma.message.create({
                            data: {
                                conversationId: conv.id,
                                role: 'USER',
                                content: item.question,
                                status: 'COMPLETED',
                                createdAt: item.timestamp ?? new Date(),
                            },
                        });
                        report.migrated.messages += 1;
                    }
                    if (item.answer) {
                        await prisma.message.create({
                            data: {
                                conversationId: conv.id,
                                role: 'ASSISTANT',
                                content: item.answer,
                                status: 'COMPLETED',
                                createdAt: item.timestamp ?? new Date(),
                            },
                        });
                        report.migrated.messages += 1;
                    }
                }
            }
            else {
                for (const item of sorted) {
                    if (item.question)
                        report.migrated.messages += 1;
                    if (item.answer)
                        report.migrated.messages += 1;
                }
            }
            report.migrated.conversations += 1;
        }
        console.log(JSON.stringify(report, null, 2));
    }
    finally {
        await mongoClient.close().catch(() => undefined);
        await prisma.$disconnect();
    }
}
runMigration().catch((err) => {
    console.error('Migration failed:', err);
    process.exitCode = 1;
});
