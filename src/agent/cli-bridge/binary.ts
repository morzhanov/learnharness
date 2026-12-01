import * as fs from "node:fs";
import * as path from "node:path";

function isExecutableFile(filePath: string): boolean {
	try {
		fs.accessSync(filePath, fs.constants.X_OK);
		return fs.statSync(filePath).isFile();
	} catch {
		return false;
	}
}

/** The first executable called `name` on PATH, then in `extraDirs`. */
export function findOnPath(name: string, extraDirs: string[] = [], env: NodeJS.ProcessEnv = process.env): string | null {
	const dirs = [...(env.PATH ?? "").split(path.delimiter).filter(Boolean), ...extraDirs];
	for (const dir of dirs) {
		const candidate = path.resolve(dir, name);
		if (isExecutableFile(candidate)) return candidate;
	}
	return null;
}
