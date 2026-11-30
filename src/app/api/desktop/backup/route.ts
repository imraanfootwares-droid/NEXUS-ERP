import { createReadStream, statSync } from "fs";
import { NextResponse, type NextRequest } from "next/server";
import { Readable } from "stream";
import { z } from "zod";
import { canAccess } from "@/lib/auth/access";
import { isSameOriginRequest } from "@/lib/auth/crypto";
import { getServerSessionContext } from "@/lib/auth/session";
import { getBackupCopyStatus, setBackupCopyFolder } from "@/lib/backups/backup-copies";
import { env, isDesktopMode } from "@/lib/env";
import { getDesktopDataDir } from "@/lib/storage/local-storage";
import {
  captureDesktopBackup,
  listLocalBackups,
  resolveLocalBackup,
  restoreDesktopFromArchive,
  restoreDesktopFromCloudBase,
  restoreDesktopFromUpload,
  restoreNewestLocalBackup,
  uploadBackupToCloudBase,
} from "@/lib/backups/desktop-backup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("backup_local") }),
  z.object({ action: z.literal("backup_cloud") }),
  z.object({ action: z.literal("restore_cloud"), licenseId: z.string().optional() }),
  z.object({ action: z.literal("restore_latest_local") }),
  z.object({ action: z.literal("restore_base64"), dataBase64: z.string().min(32) }),
  z.object({ action: z.literal("set_copy_folder"), folder: z.string().max(1000).nullable() }),
  z.object({ action: z.literal("copy_now") }),
]);

/** Changing where backups are copied is for the owner, or staff allowed to manage backups. */
async function canManageBackups(): Promise<boolean> {
  const ctx = await getServerSessionContext();
  if (!ctx?.tenant) return false;
  return ctx.user.role === "owner" || canAccess(ctx, "backups.manage").allowed;
}

function isAuthorizedDesktopCaller(request: NextRequest): boolean {
  const internalHdr = request.headers.get("x-nexus-internal-secret");
  if (internalHdr && env.AUTH_SECRET && internalHdr === env.AUTH_SECRET) {
    return true;
  }
  return isSameOriginRequest(request);
}

export async function GET(request: NextRequest) {
  if (!isDesktopMode()) {
    return NextResponse.json({ error: "Only available in desktop mode." }, { status: 404 });
  }

  const downloadName = request.nextUrl.searchParams.get("download");
  if (downloadName) {
    try {
      const file = resolveLocalBackup(downloadName);
      if (!file) {
        return NextResponse.json({ error: "Backup file not found." }, { status: 404 });
      }
      return new NextResponse(Readable.toWeb(createReadStream(file)) as ReadableStream, {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": String(statSync(file).size),
          "Content-Disposition": `attachment; filename="${downloadName}"`,
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return NextResponse.json({ error: "Invalid backup filename." }, { status: 400 });
    }
  }

  const backups = listLocalBackups();
  return NextResponse.json(
    {
      backups,
      backupsBytes: backups.reduce((sum, b) => sum + b.sizeBytes, 0),
      dataFolder: getDesktopDataDir(),
      copies: getBackupCopyStatus(),
      cloudConfigured: Boolean(env.NEXUS_LICENSE_SERVER_URL),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: NextRequest) {
  if (!isDesktopMode()) {
    return NextResponse.json({ error: "Only available in desktop mode." }, { status: 404 });
  }
  if (!isAuthorizedDesktopCaller(request)) {
    return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403 });
  }

  // A backup file chosen by the owner is sent as it is, however large.
  if (request.headers.get("content-type") === "application/octet-stream") {
    if (!request.body) return NextResponse.json({ error: "The backup file is empty." }, { status: 400 });
    try {
      const res = await restoreDesktopFromUpload(Readable.fromWeb(request.body as import("stream/web").ReadableStream));
      return NextResponse.json({ ok: true, ...res });
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Backup/restore operation failed." },
        { status: 500 }
      );
    }
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid backup action." }, { status: 400 });
  }

  try {
    if (parsed.data.action === "set_copy_folder" || parsed.data.action === "copy_now") {
      if (!(await canManageBackups())) {
        return NextResponse.json({ error: "Only the owner can change where backups are copied." }, { status: 403 });
      }
      if (parsed.data.action === "set_copy_folder") {
        try {
          return NextResponse.json({ ok: true, copies: setBackupCopyFolder(parsed.data.folder) });
        } catch (err) {
          return NextResponse.json({ error: err instanceof Error ? err.message : "That folder cannot be used." }, { status: 400 });
        }
      }
      // A fresh backup, so the copy is up to date; it is copied as part of saving.
      const res = await captureDesktopBackup();
      return NextResponse.json({ ok: res.copy.copied, error: res.copy.error, filename: res.filename, copies: getBackupCopyStatus() });
    }

    if (parsed.data.action === "backup_local") {
      const res = await captureDesktopBackup();
      return NextResponse.json({
        ok: true,
        copy: res.copy,
        filename: res.filename,
        sizeBytes: res.sizeBytes,
        tableCount: res.tableCount,
        rowCount: res.rowCount,
        assetCount: res.assetCount,
      });
    }

    if (parsed.data.action === "backup_cloud") {
      const res = await captureDesktopBackup();
      const cloud = env.NEXUS_LICENSE_SERVER_URL
        ? await uploadBackupToCloudBase(res.filePath)
        : { ok: false, key: undefined, error: "Cloud backup server URL is not configured (saved locally only)." };
      return NextResponse.json({
        ok: true,
        localFilename: res.filename,
        sizeBytes: res.sizeBytes,
        tableCount: res.tableCount,
        rowCount: res.rowCount,
        cloudUploaded: cloud.ok,
        cloudKey: cloud.key ?? null,
        cloudError: cloud.error ?? null,
      });
    }

    if (parsed.data.action === "restore_cloud") {
      const res = await restoreDesktopFromCloudBase(parsed.data.licenseId);
      return NextResponse.json({ ok: true, ...res });
    }

    if (parsed.data.action === "restore_latest_local") {
      const res = await restoreNewestLocalBackup();
      if (!res) {
        return NextResponse.json({ ok: false, error: "No valid local backup found." }, { status: 404 });
      }
      return NextResponse.json({ ok: true, ...res });
    }

    const archive = Buffer.from(parsed.data.dataBase64, "base64");
    const res = await restoreDesktopFromArchive(archive);
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Backup/restore operation failed." },
      { status: 500 }
    );
  }
}
