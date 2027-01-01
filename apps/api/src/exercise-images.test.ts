import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import jwt from "jsonwebtoken";

const { exercise, count, create } = vi.hoisted(() => ({
  exercise: vi.fn(), count: vi.fn(), create: vi.fn(),
}));
vi.mock("./database.js", () => ({
  db: { orm: { public: {
    Exercise: { where: () => ({ firstOrThrow: exercise }) },
    ExerciseImage: { where: () => ({ aggregate: count }), create },
  } }, close: vi.fn() },
}));

const secret = randomBytes(32).toString("hex");
const stagingName = ".kir-fit-exercise-staging-v1";
const boundary = "fit-test-upload";
const start = `--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="Photo.PNG"\r\nContent-Type: image/png\r\n\r\n`;
const caption = `\r\n--${boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\nexample`;
const end = `\r\n--${boundary}--\r\n`;

describe("exercise image publication", () => {
  let api: typeof import("./server.js");
  let root: string;
  let uploads: string;
  let staging: string;

  beforeAll(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "fit-images-"));
    uploads = path.join(root, "uploads");
    staging = path.join(uploads, stagingName);
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("JWT_SECRET", secret);
    vi.stubEnv("UPLOAD_DIR", uploads);
    vi.stubEnv("NUTRITION_PRIVATE_DIR", path.join(root, "nutrition"));
    api = await import("./server.js");
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    exercise.mockReset().mockResolvedValue({ id: "press" });
    count.mockReset().mockResolvedValue({ total: 3 });
    create.mockReset().mockImplementation(async (row) => row);
    expect(await fs.readdir(staging)).toEqual([]);
  });

  // Exercise the real auth and multipart middleware without binding a socket.
  function upload() {
    const req = Object.assign(new PassThrough(), {
      params: { id: "press" },
      headers: {
        authorization: `Bearer ${jwt.sign({ sub: "owner" }, secret)}`,
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "transfer-encoding": "chunked",
      },
    });
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const next = vi.fn();
    const route = api.app.router.stack.find((layer: any) =>
      layer.route?.path === "/api/exercises/:id/images")!.route!;
    const done = (async () => {
      for (const layer of route.stack) {
        const handle = layer.handle as (req: unknown, res: unknown, next: unknown) => unknown;
        await handle(req, res, next);
      }
    })();
    return { req, res, next, done };
  }

  async function stagedFile() {
    const [folder] = await fs.readdir(staging);
    const [file] = await fs.readdir(path.join(staging, folder));
    return path.join(staging, folder, file);
  }

  async function getStatus(file: string) {
    const req = new IncomingMessage(new Socket());
    req.method = "GET";
    req.url = "/uploads/" + path.relative(uploads, file);
    const res = new ServerResponse(req);
    try {
      return await new Promise<number>((resolve) => {
        res.end = () => {
          resolve(res.statusCode);
          return res;
        };
        api.app(req, res);
      });
    } finally {
      req.socket.destroy();
    }
  }

  it("keeps a growing upload private through the last part and validation, then renames before insert", async () => {
    const before = await fs.readdir(uploads);
    const payload = randomBytes(128 * 1024);
    let release!: () => void;
    const validation = new Promise<void>((resolve) => { release = resolve; });
    exercise.mockImplementationOnce(async () => {
      await validation;
      return { id: "press" };
    });
    const { req, res, next, done } = upload();
    req.write(start);
    req.write(payload);
    await vi.waitFor(async () => {
      expect((await fs.stat(await stagedFile())).size).toBeGreaterThan(0);
    });
    const pending = await stagedFile();
    expect((await fs.stat(staging)).mode & 0o777).toBe(0o700);
    expect(await getStatus(pending)).toBe(404);
    expect(await fs.readdir(uploads)).toEqual(before);
    req.write(caption);
    await vi.waitFor(async () => expect((await fs.stat(pending)).size).toBe(payload.length));
    expect(exercise).not.toHaveBeenCalled();
    const inode = (await fs.stat(pending)).ino;
    req.end(end);
    await vi.waitFor(() => expect(exercise).toHaveBeenCalledOnce());
    expect(await fs.readdir(uploads)).toEqual(before);
    create.mockImplementationOnce(async (row) => {
      const file = path.join(uploads, path.basename(row.path));
      expect((await fs.stat(file)).ino).toBe(inode);
      expect((await fs.readFile(file)).equals(payload)).toBe(true);
      return row;
    });
    release();
    await done;
    expect(next).toHaveBeenCalledExactlyOnceWith();
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({
      exerciseId: "press", caption: "example", sortOrder: 3,
      path: expect.stringMatching(/^\/uploads\/[0-9a-f-]{36}\.png$/),
    });
    expect(await fs.readdir(staging)).toEqual([]);
  });

  it("cleans a rejected multipart body, a disconnected client and a failed exercise lookup", async () => {
    const before = await fs.readdir(uploads);
    const invalid = upload();
    invalid.req.end(start + "file" + caption + "\r\n--" + boundary + "\r\ninvalid");
    await invalid.done;
    expect(invalid.next).toHaveBeenLastCalledWith(expect.any(Error));
    const aborted = upload();
    aborted.req.write(start);
    aborted.req.write(randomBytes(65536));
    await vi.waitFor(async () => expect((await fs.stat(await stagedFile())).size).toBeGreaterThan(0));
    aborted.req.destroy();
    await aborted.done;
    expect(aborted.next).toHaveBeenLastCalledWith(expect.any(Error));
    const missing = upload();
    exercise.mockRejectedValueOnce(new Error("not found"));
    missing.req.end(start + "file" + end);
    await missing.done;
    expect(missing.next).toHaveBeenLastCalledWith(expect.any(Error));
    expect(create).not.toHaveBeenCalled();
    expect(await fs.readdir(staging)).toEqual([]);
    expect(await fs.readdir(uploads)).toEqual(before);
  });

  it("keeps the existing MIME filter and 5 MiB limit", async () => {
    const wrong = upload();
    wrong.req.end(start.replace("image/png", "text/plain") + "file" + end);
    await wrong.done;
    expect(wrong.res.status).toHaveBeenCalledWith(400);
    const large = upload();
    large.req.write(start);
    large.req.write(Buffer.alloc(5 * 1024 * 1024 + 1));
    large.req.end(end);
    await large.done;
    expect(large.next).toHaveBeenLastCalledWith(expect.objectContaining({ code: "LIMIT_FILE_SIZE" }));
    expect(exercise).not.toHaveBeenCalled();
    expect(await fs.readdir(staging)).toEqual([]);
  });

  it("cleans the staged file and skips the insert when rename fails", async () => {
    const before = await fs.readdir(uploads);
    const error = new Error("rename failed");
    const rename = vi.spyOn(fs, "rename").mockRejectedValueOnce(error);
    try {
      const { req, done, next } = upload();
      req.end(start + "unpublished" + end);
      await done;
      expect(next).toHaveBeenLastCalledWith(error);
      expect(create).not.toHaveBeenCalled();
      expect(await fs.readdir(staging)).toEqual([]);
      expect(await fs.readdir(uploads)).toEqual(before);
    } finally {
      rename.mockRestore();
    }
  });

  it("preserves the published bytes if the insert acknowledgement is lost", async () => {
    create.mockRejectedValueOnce(new Error("connection lost"));
    const { req, done, next } = upload();
    req.end(start + "published" + end);
    await done;
    expect(next).toHaveBeenLastCalledWith(expect.any(Error));
    const filename = path.basename(create.mock.calls[0][0].path);
    expect(await fs.readFile(path.join(uploads, filename), "utf8")).toBe("published");
    expect(await fs.readdir(staging)).toEqual([]);
  });

  it("does not overwrite a pre-existing public file on a UUID collision", async () => {
    const id = "4cfe1752-cea0-4bdf-b635-9c0e0e465eb5";
    const original = path.join(uploads, id + ".png");
    await fs.writeFile(original, "existing");
    const uuid = vi.spyOn(crypto, "randomUUID").mockReturnValue(id);
    try {
      const { req, done, next } = upload();
      req.end(start + "replacement" + end);
      await done;
      expect(next).toHaveBeenLastCalledWith(expect.any(Error));
      expect(create).not.toHaveBeenCalled();
      expect(await fs.readFile(original, "utf8")).toBe("existing");
      expect(await fs.readdir(staging)).toEqual([]);
    } finally {
      uuid.mockRestore();
    }
  });
});
