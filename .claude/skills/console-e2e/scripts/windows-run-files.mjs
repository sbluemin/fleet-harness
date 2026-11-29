// Local NTFS only. A scope pins each path component (including ancestors above the private
// tree) without sharing delete access. Open the reparse point, never its target. Destruction
// addresses the same checked handle, never a recursive path-based delete.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export class WindowsRunError extends Error {
  constructor(code) { super(`Windows run filesystem check failed (${code})`); this.code = code; }
}
const fail = (code) => { throw new WindowsRunError(code); };
const requireConsole = createRequire(new URL('../../../../runtime/fleet-console/package.json', import.meta.url));
const packageDir = fileURLToPath(new URL('../../../../runtime/fleet-console/node_modules/koffi/', import.meta.url));
let bindings;
function bind() {
  if (process.platform !== 'win32') fail('unsupported_platform');
  if (bindings) return bindings;
  try {
    // Do not fall back to a global, NODE_PATH or main-checkout installation.
    const modules = path.join(fs.realpathSync(fileURLToPath(new URL('../../../../', import.meta.url))), 'node_modules');
    if (fs.realpathSync(modules) !== modules) fail('native_binding_unverified');
    const actual = fs.realpathSync(packageDir);
    const rel = path.relative(modules, actual);
    const manifest = JSON.parse(fs.readFileSync(path.join(actual, 'package.json'), 'utf8'));
    if (rel.startsWith('..') || path.isAbsolute(rel) || manifest.name !== 'koffi' || manifest.version !== requireConsole('./package.json').dependencies.koffi) fail('native_binding_unverified');
    const k = requireConsole(actual);
    if (k.sizeof('void *') !== 8) fail('unsupported_platform');
    // System KnownDLLs, not command-line tools resolved from PATH.
    const kernel = k.load('kernel32.dll'), adv = k.load('advapi32.dll');
    const unicode = k.struct({ Length: 'uint16', MaximumLength: 'uint16', Buffer: 'str16' });
    const attributes = k.struct({ Length: 'uint32', RootDirectory: 'void *', ObjectName: k.pointer(unicode), Attributes: 'uint32', SecurityDescriptor: 'void *', SecurityQualityOfService: 'void *' });
    const api = { attributesSize: k.sizeof(attributes), create: k.load('ntdll.dll').func('__stdcall', 'NtCreateFile', 'int32', [k.out(k.pointer('void *')), 'uint32', k.pointer(attributes), 'void *', 'void *', 'uint32', 'uint32', 'uint32', 'uint32', 'void *', 'uint32']) };
    for (const [dll, signatures] of [[kernel, [
      'void * __stdcall CreateFileW(str16, uint32, uint32, void *, uint32, uint32, void *)',
      'int __stdcall CloseHandle(void *)', 'void * __stdcall GetCurrentProcess()', 'void * __stdcall LocalFree(void *)',
      'uint32 __stdcall GetLastError()', 'uint32 __stdcall GetDriveTypeW(str16)',
      'int __stdcall GetVolumeInformationByHandleW(void *, void *, uint32, void *, void *, void *, void *, uint32)',
      'uint32 __stdcall GetFinalPathNameByHandleW(void *, void *, uint32, uint32)',
      'int __stdcall GetFileInformationByHandle(void *, void *)', 'int __stdcall SetFileInformationByHandle(void *, int, void *, uint32)',
      'int __stdcall GetFileInformationByHandleEx(void *, int, void *, uint32)', 'int __stdcall SetFilePointerEx(void *, int64, void *, uint32)',
      'int __stdcall WriteFile(void *, void *, uint32, _Out_ uint32 *, void *)',
      'int __stdcall SetEndOfFile(void *)', 'int __stdcall FlushFileBuffers(void *)',
    ]], [adv, [
      'int __stdcall OpenProcessToken(void *, uint32, _Out_ void **)',
      'int __stdcall GetTokenInformation(void *, int, void *, uint32, _Out_ uint32 *)',
      'int __stdcall ConvertSidToStringSidW(void *, _Out_ void **)',
      'uint32 __stdcall GetSecurityInfo(void *, uint32, uint32, _Out_ void **, void *, void *, void *, _Out_ void **)',
      'int __stdcall ConvertSecurityDescriptorToStringSecurityDescriptorW(void *, uint32, uint32, _Out_ void **, void *)',
    ]]]) for (const sig of signatures) api[sig.match(/__stdcall (\w+)/)[1]] = dll.func(sig);
    const chars = (ptr) => { try { return k.decode.string16(ptr); } finally { api.LocalFree(ptr); } };
    const sidText = (ptr) => { const out = [null]; if (!api.ConvertSidToStringSidW(ptr, out)) fail('sid_unverified'); return chars(out[0]); };
    const token = [null];
    if (!api.OpenProcessToken(api.GetCurrentProcess(), 8 /* TOKEN_QUERY */, token)) fail('sid_unverified');
    let sid;
    try {
      const size = [0]; api.GetTokenInformation(token[0], 1 /* TokenUser */, null, 0, size);
      if (!size[0] || size[0] > 65536) fail('sid_unverified');
      const data = Buffer.alloc(size[0]);
      if (!api.GetTokenInformation(token[0], 1, data, data.length, size)) fail('sid_unverified');
      sid = sidText(k.decode(data, 0, 'void *'));
    } finally { api.CloseHandle(token[0]); }
    bindings = { k, api, sid, sidText, chars };
    return bindings;
  } catch (error) { if (error instanceof WindowsRunError) throw error; fail('native_binding_unavailable'); }
}

// Win32 normalisation (ADS, devices, trailing dots, 8.3 aliases, case) must never silently
// select a different entry than the caller listed. The handle's final name is checked too.
function canonical(file) {
  if (typeof file !== 'string' || !/^[A-Z]:\\/.test(file) || path.resolve(file) !== file || file.slice(3).split('\\').some(s => /[\x00-\x1f<>:"/|?*]|[ .]$/.test(s) || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])(?:\.|$)/i.test(s))) fail('path_invalid');
}
function privateAcl(native, h) {
  const { api, sid, chars, sidText } = native, owner = [null], desc = [null], text = [null];
  if (api.GetSecurityInfo(h, 1 /* SE_FILE_OBJECT */, 5 /* OWNER | DACL */, owner, null, null, null, desc) !== 0) fail('acl_unverified');
  try {
    if (sidText(owner[0]) !== sid) fail('foreign_owner');
    if (!api.ConvertSecurityDescriptorToStringSecurityDescriptorW(desc[0], 1, 4, text, null)) fail('acl_unverified');
    const sddl = chars(text[0]);
    if (!/^D:(?:P|AI|AR)*(?:\([^()]+\))+$/.test(sddl)) fail('acl_unverified');
    const inherited = { file: false, dir: false };
    for (const [, body] of sddl.matchAll(/\(([^()]+)\)/g)) {
      const ace = body.split(';');
      if (ace.length !== 6 || !['A', 'D'].includes(ace[0]) || ace[3] || ace[4]) fail('acl_unverified');
      if (ace[0] !== 'A') continue;
      if (![sid, 'SY', 'BA'].includes(ace[5])) fail('acl_not_private');
      if (ace[5] === sid) {
        inherited.file ||= ace[1].includes('OI'); inherited.dir ||= ace[1].includes('CI');
      }
    }
    // A normal directory has no data stream; a regular file has exactly the unnamed one.
    // Never dispose of an alternate stream whose contents are absent from the reviewed listing.
    const streams = Buffer.alloc(1024);
    if (api.GetFileInformationByHandleEx(h, 7 /* FileStreamInfo */, streams, streams.length)) {
      const length = streams.readUInt32LE(4);
      if (streams.readUInt32LE(0) !== 0 || length !== 14 || streams.toString('utf16le', 24, 24 + length) !== '::$DATA') fail('unlisted_stream');
    } else if (api.GetLastError() !== 38 /* ERROR_HANDLE_EOF: no streams */) fail('streams_unverified');
    return inherited;
  } finally { api.LocalFree(desc[0]); }
}
const READ_CONTROL = 0x20000, ATTR = 0x80, DELETE = 0x10000, WRITE = 0x40000000;
class Scope {
  constructor() { this.native = bind(); this.pins = new Map(); this.volumes = new Set(); }
  close(file) {
    const record = this.pins.get(file);
    if (record) { this.pins.delete(file); this.native.api.CloseHandle(record.h); }
  }
  open(file, priv, access = 0, optional = false, created = null) {
    canonical(file);
    const parent = path.dirname(file);
    if (parent !== file) {
      const directory = this.open(parent, false, 0, optional);
      if (!directory) return null;
      if (!directory.dir) fail('path_not_directory');
    }
    let record = this.pins.get(file);
    const { api, k } = this.native;
    if (!record) {
      if (this.pins.size >= 32000) fail('too_many_entries');
      const flags = 0x02000000 | 0x00200000; // BACKUP_SEMANTICS | OPEN_REPARSE_POINT
      const disposable = this.disposalRoot && (file === this.disposalRoot || file.startsWith(`${this.disposalRoot}\\`));
      const h = created ?? api.CreateFileW(file, 1 /* FILE_READ_DATA / LIST_DIRECTORY: metadata-only handles do not enforce sharing */ | ATTR | READ_CONTROL | access | (disposable ? DELETE : 0), 1 /* share read only */, null, 3, flags, null);
      const code = api.GetLastError();
      if (!h || k.address(h) === 0xffffffffffffffffn) {
        if (optional && (code === 2 || code === 3)) return null;
        fail(`path_unavailable_${code}`);
      }
      try {
        const info = Buffer.alloc(52);
        if (!api.GetFileInformationByHandle(h, info)) fail('identity_unverified');
        const attrs = info.readUInt32LE(0), dir = Boolean(attrs & 0x10);
        if (attrs & (0x400 | 0x40) || (!dir && info.readUInt32LE(40) !== 1)) fail('link_or_special_file');
        const dev = String(info.readUInt32LE(28)), ino = String((BigInt(info.readUInt32LE(44)) << 32n) | BigInt(info.readUInt32LE(48)));
        if (ino === '0') fail('identity_unverified');
        const name = Buffer.alloc((file.length + 8) * 2), n = api.GetFinalPathNameByHandleW(h, name, name.length / 2, 0);
        if (!n || n >= name.length / 2 || name.toString('utf16le', 0, n * 2) !== `\\\\?\\${file}`) fail('path_alias');
        const volume = `${path.parse(file).root}:${dev}`;
        if (!this.volumes.has(volume)) {
          const fsName = Buffer.alloc(64);
          if (api.GetDriveTypeW(path.parse(file).root) !== 3 || !api.GetVolumeInformationByHandleW(h, null, 0, null, null, null, fsName, 32) || fsName.toString('utf16le').split('\0')[0] !== 'NTFS') fail('unsupported_filesystem');
          this.volumes.add(volume);
        }
        record = { h, dir, dev, ino, disposable: Boolean(disposable || created), private: priv ? privateAcl(this.native, h) : null };
        this.pins.set(file, record);
      } catch (error) { api.CloseHandle(h); throw error; }
    } else if (priv && !record.private) {
      record.private = privateAcl(this.native, record.h);
    }
    return record;
  }
  stat(file, opts) {
    const r = this.open(file, true, file === this.writableReceipt ? WRITE : 0, true);
    if (!r) return null;
    const stat = fs.lstatSync(file, { bigint: true });
    if (String(stat.dev) !== r.dev || String(stat.ino) !== r.ino || stat.isDirectory() !== r.dir || (!r.dir && !stat.isFile())) fail('identity_unverified');
    return opts?.bigint ? stat : fs.lstatSync(file);
  }
  requireInheritance(file, type) {
    if (!this.open(file, true).private[type]) fail('inheritance_unverified');
  }
  create(file, text = null) {
    canonical(file);
    const dir = text === null, parent = this.open(path.dirname(file), true), { api } = this.native;
    if (!parent.dir || this.pins.has(file) || this.pins.size >= 31999) fail('exclusive_create_failed');
    this.requireInheritance(path.dirname(file), dir ? 'dir' : 'file');
    const name = path.basename(file), length = Buffer.byteLength(name, 'utf16le');
    if (length > 510) fail('path_invalid');
    // FILE_CREATE returns the newly created object *and its handle atomically*. Creating a
    // directory by path and then opening it could adopt a replacement in between.
    const object = { Length: api.attributesSize, RootDirectory: parent.h,
      ObjectName: { Length: length, MaximumLength: length, Buffer: name }, Attributes: 0x40 /* OBJ_CASE_INSENSITIVE */ };
    const out = [null];
    const status = api.create(out, ATTR | READ_CONTROL | DELETE | 0x100000 /* SYNCHRONIZE */ | (dir ? 0 : WRITE), object,
      Buffer.alloc(16), null, 0, 1, 2 /* FILE_CREATE */, 0x200000 | 0x20 /* OPEN_REPARSE_POINT | SYNCHRONOUS_IO_NONALERT */ | (dir ? 1 : 0x40), null, 0);
    if (status !== 0 || !out[0]) fail('exclusive_create_failed');
    const record = this.open(file, true, 0, false, out[0]);
    if (record.dir !== dir || record.dev !== parent.dev) fail('identity_unverified');
    if (!dir) {
      const buf = Buffer.from(typeof text === 'function' ? text({ path: file, dev: record.dev, ino: record.ino }) : text), wrote = [0];
      if (!api.WriteFile(record.h, buf, buf.length, wrote, null) || wrote[0] !== buf.length || !api.FlushFileBuffers(record.h)) fail('private_write_failed');
    }
    return { dev: record.dev, ino: record.ino };
  }
  remove(file) {
    const pinned = this.pins.get(file);
    if (!pinned?.private || !pinned.disposable) fail('identity_unverified');
    const { h } = pinned, info = Buffer.alloc(52);
    if (!this.native.api.GetFileInformationByHandle(h, info) || info.readUInt32LE(0) & 0x400 || (!pinned.dir && info.readUInt32LE(40) !== 1)) fail('link_or_special_file');
    privateAcl(this.native, h);
    // FileDispositionInfo refuses a non-empty directory. A new, unreviewed child is never visited.
    if (!this.native.api.SetFileInformationByHandle(h, 4, Buffer.from([1]), 1)) fail('remove_failed');
    this.close(file);
  }
  replace(file, value) {
    if (file !== this.writableReceipt) fail('receipt_write_not_held');
    const { h } = this.pins.get(file), buf = Buffer.from(value), wrote = [0], { api } = this.native;
    // Update only the verified receipt object. An interrupted/torn write fails JSON/authority
    // validation; replacing an unpinned destination by name would risk overwriting a different file.
    if (!api.SetFilePointerEx(h, 0, null, 0) || !api.WriteFile(h, buf, buf.length, wrote, null) || wrote[0] !== buf.length || !api.SetEndOfFile(h) || !api.FlushFileBuffers(h)) fail('receipt_write_failed');
  }
}
export function withWindowsFiles(callback) {
  const scope = new Scope();
  try { return callback(scope); } finally { for (const p of scope.pins.keys()) scope.close(p); }
}
