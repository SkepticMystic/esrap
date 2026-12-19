/** @import { BaseNode, Command, Visitors, PrintOptions } from './types.js' */
import { encode } from '@jridgewell/sourcemap-codec';
import { Context, dedent, indent, location, margin, newline, space } from './context.js';
import { Tokens } from './tokens.js';

/** @type {(str: string) => string} str */
let btoa = () => {
	throw new Error('Unsupported environment: `window.btoa` or `Buffer` should be supported.');
};

if (typeof window !== 'undefined' && typeof window.btoa === 'function') {
	btoa = (str) => window.btoa(unescape(encodeURIComponent(str)));
} else if (typeof Buffer === 'function') {
	btoa = (str) => Buffer.from(str, 'utf-8').toString('base64');
}

class SourceMap {
	version = 3;

	/** @type {string[]} */
	names = [];

	/**
	 * @param {[number, number, number, number][][]} mappings
	 * @param {PrintOptions} opts
	 */
	constructor(mappings, opts) {
		this.sources = [opts.sourceMapSource || null];
		this.sourcesContent = [opts.sourceMapContent || null];
		this.mappings = opts.sourceMapEncodeMappings === false ? mappings : encode(mappings);
	}

	/**
	 * Returns a JSON representation suitable for saving as a `*.map` file
	 */
	toString() {
		return JSON.stringify(this);
	}

	/**
	 * Returns a base64-encoded JSON representation suitable for inlining at the bottom of a file with `//# sourceMappingURL={...}`
	 */
	toUrl() {
		return 'data:application/json;charset=utf-8;base64,' + btoa(this.toString());
	}
}

/**
 * @template {BaseNode} [T=BaseNode]
 * @param {T} node
 * @param {Visitors<T>} visitors
 * @param {PrintOptions} opts
 * @returns {{ code: string, map: any }} // TODO
 */
export function print(node, visitors, opts = {}) {
	/** @type {Command[]} */
	const commands = [];

	const tokens = opts.tokens ? new Tokens(opts.tokens) : null;

	// @ts-ignore some nonsense I don't understand
	const context = new Context(visitors, commands, tokens);

	context.visit(node);

	/** @typedef {[generatedColumn: number, sourceIndex: number, originalLine: number, originalColumn: number]} Segment */

	let code = '';
	let current_column = 0;

	/** @type {Segment[][]} */
	let mappings = [];

	/** @type {Segment[]} */
	let current_line = [];

	/** @param {string} str */
	function append(str) {
		code += str;

		let last = -1;

		for (let i = str.indexOf('\n'); i !== -1; i = str.indexOf('\n', i + 1)) {
			mappings.push(current_line);
			current_line = [];
			last = i;
		}

		current_column = last === -1 ? current_column + str.length : str.length - last - 1;
	}

	let current_newline = '\n';
	const indent_str = opts.indent ?? '\t';

	let needs_newline = false;
	let needs_margin = false;
	let needs_space = false;

	/** pending locations, as flat `line, column` pairs @type {number[]} */
	const pending_locations = [];

	/**
	 * @param {number} line
	 * @param {number} column
	 */
	function add_segment(line, column) {
		const prev = current_line[current_line.length - 1];
		line -= 1;

		if (!prev || prev[0] !== current_column || prev[2] !== line || prev[3] !== column) {
			current_line.push([
				current_column,
				0, // source index is always zero
				line,
				column
			]);
		}
	}

	/**
	 * @param {number} line
	 * @param {number} column
	 */
	function add_location(line, column) {
		// Locations must not flush whitespace, but should follow it if more text is written.
		if (needs_newline || needs_space) {
			pending_locations.push(line, column);
		} else {
			add_segment(line, column);
		}
	}

	function flush_locations() {
		if (pending_locations.length === 0) return;

		for (let i = 0; i < pending_locations.length; i += 2) {
			add_segment(pending_locations[i], pending_locations[i + 1]);
		}

		pending_locations.length = 0;
	}

	/** @param {Command[]} commands */
	function run(commands) {
		for (let i = 0; i < commands.length; i += 1) {
			const command = commands[i];

			if (typeof command === 'string') {
				if (needs_newline) {
					append(needs_margin ? '\n' + current_newline : current_newline);
				} else if (needs_space) {
					append(' ');
				}

				needs_margin = needs_newline = needs_space = false;

				flush_locations();
				append(command);
			} else if (typeof command === 'number') {
				if (command === location) {
					// a location is stored inline as `location, line, column`
					const line = /** @type {number} */ (commands[++i]);
					const column = /** @type {number} */ (commands[++i]);
					add_location(line, column);
				} else if (command === newline) {
					needs_newline = true;
				} else if (command === margin) {
					needs_margin = true;
				} else if (command === space) {
					needs_space = true;
				} else if (command === indent) {
					current_newline += indent_str;
				} else if (command === dedent) {
					// `slice(0, -0)` would return an empty string, dropping the newline
					current_newline = current_newline.slice(0, current_newline.length - indent_str.length);
				}
			} else if (Array.isArray(command)) {
				run(command);
			} else if (command.type === 'Location') {
				// `context.location()` no longer creates these, but a `Command[]` given to `new Context()` might have them
				add_location(command.line, command.column);
			}
		}
	}

	run(commands);

	// Preserve trailing mappings without emitting trailing whitespace.
	flush_locations();
	mappings.push(current_line);

	/** @type {SourceMap} */
	let map;

	return {
		code,
		// create sourcemap lazily in case we don't need it
		get map() {
			return (map ??= new SourceMap(mappings, opts));
		}
	};
}

// it sucks that we have to export the class rather than just
// re-exporting it via public.d.ts, but otherwise TypeScript
// gets confused about private fields because it is really dumb!
export { Context };
