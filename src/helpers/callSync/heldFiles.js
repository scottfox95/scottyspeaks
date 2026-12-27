// What the hub holds in passing, encrypted on disk: a call's text (AES-256-GCM)
// and its audio (AES-256-CTR, so uploads resume and playback can seek; the
// checksum of the audio itself is verified before it is ever handed out).
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Transform } = require("stream");
const { pipeline } = require("stream/promises");

const HEADER = 16;

class HeldFiles {
  // key: 32 bytes, kept encrypted by macOS.
  constructor({ root, key }) {
    this.root = root;
    this.key = key;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  }
  ids() {
    return fs.readdirSync(this.root);
  }
  file(id, name) {
    return path.join(this.root, id, name);
  }

  // ---- text --------------------------------------------------------------
  writeText(id, name, value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(`${id}/${name}`));
    const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    const file = this.file(id, `${name}.text`);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, Buffer.concat([iv, cipher.getAuthTag(), body]), { mode: 0o600 });
    fs.renameSync(temporary, file);
  }
  // Null when it isn't held, or can't be opened any more.
  readText(id, name) {
    try {
      const data = fs.readFileSync(this.file(id, `${name}.text`));
      const decipher = crypto.createDecipheriv("aes-256-gcm", this.key,data.subarray(0, 12));
      decipher.setAAD(Buffer.from(`${id}/${name}`));
      decipher.setAuthTag(data.subarray(12, 28));
      return JSON.parse(
        Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8")
      );
    } catch {
      return null;
    }
  }
  hasText(id, name) {
    return fs.existsSync(this.file(id, `${name}.text`));
  }
  removeText(id, name) {
    fs.rmSync(this.file(id, `${name}.text`), { force: true });
    this.tidyFolder(id);
  }

  // ---- audio -------------------------------------------------------------
  hasAudio(id, sha) {
    return fs.existsSync(this.file(id, `${sha}.audio`));
  }
  // Bytes of an unfinished upload that are here already.
  arrived(id, sha) {
    try {
      return Math.max(0, fs.statSync(this.file(id, `${sha}.part`)).size - HEADER);
    } catch {
      return 0;
    }
  }
  cipher(iv, offset) {
    const block = (BigInt(`0x${iv.toString("hex")}`) + BigInt(Math.floor(offset / 16))) % 2n ** 128n;
    const counter = Buffer.from(block.toString(16).padStart(32, "0"), "hex");
    const cipher = crypto.createCipheriv("aes-256-ctr", this.key, counter);
    cipher.update(Buffer.alloc(offset % 16));
    return cipher;
  }
  header(file) {
    const iv = Buffer.alloc(HEADER);
    const fd = fs.openSync(file, "r");
    try {
      if (fs.readSync(fd, iv, 0, HEADER, 0) !== HEADER) throw new Error("Incomplete file");
    } finally {
      fs.closeSync(fd);
    }
    return iv;
  }
  // Adds chunks at `offset`, which must be where the file ends. check(total)
  // may throw to refuse more. Returns the new length.
  async append(id, sha, offset, chunks, check) {
    const file = this.file(id, `${sha}.part`);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    if (!offset) fs.writeFileSync(file, crypto.randomBytes(HEADER), { mode: 0o600 });
    const cipher = this.cipher(this.header(file), offset);
    const output = await fs.promises.open(file, "a", 0o600);
    let written = offset;
    try {
      for await (const chunk of chunks) {
        check(written + chunk.length);
        await output.appendFile(cipher.update(chunk));
        written += chunk.length;
      }
    } finally {
      // Bytes that arrived before a broken connection are kept for resuming.
      await output.sync().catch(() => {});
      await output.close();
    }
    return written;
  }
  // Takes in a whole file that is already checked.
  keep(id, sha, source) {
    const part = this.file(id, `${sha}.part`);
    fs.mkdirSync(path.dirname(part), { recursive: true, mode: 0o700 });
    fs.writeFileSync(part, crypto.randomBytes(HEADER), { mode: 0o600 });
    const cipher = this.cipher(this.header(part), 0);
    const buffer = Buffer.alloc(4 * 1024 * 1024);
    const input = fs.openSync(source, "r");
    const output = fs.openSync(part, "a");
    try {
      for (let read; (read = fs.readSync(input, buffer, 0, buffer.length, null)) > 0; )
        fs.writeSync(output, cipher.update(buffer.subarray(0, read)));
    } finally {
      fs.closeSync(input);
      fs.closeSync(output);
    }
    fs.renameSync(part, this.file(id, `${sha}.audio`));
  }
  // Makes a complete upload available if it is what it claims to be.
  async finish(id, sha) {
    const part = this.file(id, `${sha}.part`);
    const digest = crypto.createHash("sha256");
    for await (const chunk of this.read(part)) digest.update(chunk);
    if (digest.digest("hex") !== sha) {
      fs.rmSync(part, { force: true });
      return false;
    }
    fs.renameSync(part, this.file(id, `${sha}.audio`));
    return true;
  }
  read(file, start = 0, end = Infinity) {
    const cipher = this.cipher(this.header(file), start);
    const input = fs.createReadStream(file, {
      start: start + HEADER,
      ...(end === Infinity ? {} : { end: end + HEADER }),
      highWaterMark: 1024 * 1024,
    });
    const output = new Transform({
      transform: (chunk, _encoding, done) => done(null, cipher.update(chunk)),
    });
    input.on("error", (error) => output.destroy(error));
    output.on("close", () => input.destroy());
    return input.pipe(output);
  }
  // { size, open(start, end) } for serving a file or part of it.
  source(id, sha) {
    const file = this.file(id, `${sha}.audio`);
    return {
      size: fs.statSync(file).size - HEADER,
      open: (start, end) => this.read(file, start, end),
    };
  }
  async extract(id, sha, destination) {
    fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    await pipeline(
      this.read(this.file(id, `${sha}.audio`)),
      fs.createWriteStream(destination, { mode: 0o600 })
    );
  }

  // ---- letting go --------------------------------------------------------
  // Deletes audio, finished or not, that `wanted(sha)` doesn't ask for.
  keepAudio(id, wanted) {
    for (const name of this.names(id)) {
      const sha = /^([a-f0-9]{64})\.(?:part|audio)$/.exec(name)?.[1];
      if (sha && !wanted(sha)) fs.rmSync(this.file(id, name), { force: true });
    }
    this.tidyFolder(id);
  }
  drop(id) {
    fs.rmSync(path.join(this.root, id), { recursive: true, force: true });
  }
  names(id) {
    try {
      return fs.readdirSync(path.join(this.root, id));
    } catch {
      return [];
    }
  }
  tidyFolder(id) {
    try {
      if (!this.names(id).length) fs.rmdirSync(path.join(this.root, id));
    } catch {}
  }
  bytes(id) {
    return this.names(id).reduce((sum, name) => sum + fs.statSync(this.file(id, name)).size, 0);
  }
}

module.exports = { HeldFiles };
