import mongoose, { type ClientSession } from "mongoose";
import { PlatformAuditLog } from "../../models/PlatformAuditLog";

export async function withPlatformTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  let result!: T;
  try {
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}

export async function writePlatformAudit(entry: Record<string, unknown>, session: ClientSession) {
  const [created] = await PlatformAuditLog.create([entry], { session });
  return created;
}
