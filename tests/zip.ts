/** A minimal zip writer for tests, so they don't need the system zip tool. Writes what
 * `zip -r` does for small files: a folder entry for each parent folder, then each file,
 * deflated unless stored is asked for. No zip64. */
import zlib from "node:zlib";

export function writeZip(files: Record<string, string | Buffer>, options: { stored?: boolean } = {}): Buffer {
	const entries = new Map<string, Buffer | null>();
	for (const name of Object.keys(files).sort()) {
		const parts = name.split("/");
		for (let i = 1; i < parts.length; i++) entries.set(`${parts.slice(0, i).join("/")}/`, null);
		entries.set(name, Buffer.from(files[name]!));
	}
	const locals: Buffer[] = [];
	const central: Buffer[] = [];
	let offset = 0;
	for (const [name, data] of entries) {
		const nameBytes = Buffer.from(name, "utf8");
		const content = data ?? Buffer.alloc(0);
		const method = data && !options.stored ? 8 : 0;
		const packed = method === 8 ? zlib.deflateRawSync(content) : content;
		const crc = zlib.crc32(content) >>> 0;
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(method, 8);
		local.writeUInt16LE(0x21, 12); // 1980-01-01, the earliest DOS date
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(packed.length, 18);
		local.writeUInt32LE(content.length, 22);
		local.writeUInt16LE(nameBytes.length, 26);
		const header = Buffer.alloc(46);
		header.writeUInt32LE(0x02014b50, 0);
		header.writeUInt16LE(20, 4);
		header.writeUInt16LE(20, 6);
		header.writeUInt16LE(method, 10);
		header.writeUInt16LE(0x21, 14);
		header.writeUInt32LE(crc, 16);
		header.writeUInt32LE(packed.length, 20);
		header.writeUInt32LE(content.length, 24);
		header.writeUInt16LE(nameBytes.length, 28);
		header.writeUInt32LE(data ? 0 : 0x10, 38); // MS-DOS directory attribute
		header.writeUInt32LE(offset, 42);
		locals.push(local, nameBytes, packed);
		central.push(header, nameBytes);
		offset += local.length + nameBytes.length + packed.length;
	}
	const directory = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.size, 8);
	end.writeUInt16LE(entries.size, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}
