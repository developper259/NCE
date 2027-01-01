/**
 * This function is sent as fixed source to NCE's Node runtime. Loading the
 * project's SDK in the child keeps executable workspace code out of Electron's
 * main process, and works when the app code is inside app.asar.
 */
export function compileTypeScript(): void {
  const fs = require("node:fs") as typeof import("node:fs");
  const path = require("node:path") as typeof import("node:path");
  const job = JSON.parse(process.argv[1]) as {
    sdk: string; source: string; config: string | null; outputRoot: string;
    scratch: string; manifest: string; run: boolean;
  };
  const ts = require(job.sdk) as typeof import("typescript");
  const within = (root: string, value: string) => {
    const relative = path.relative(root, value);
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  };
  const allowOutput = (file: string) => {
    const full = path.resolve(file);
    if (!within(job.outputRoot, full)) throw new Error("The TypeScript output path is outside the allowed build folder.");
    for (let folder = path.dirname(full); ; folder = path.dirname(folder)) {
      if (fs.existsSync(folder)) {
        if (!within(job.outputRoot, fs.realpathSync(folder)))
          throw new Error("The TypeScript output directory is outside the allowed build folder.");
        break;
      }
    }
    const current = fs.lstatSync(full, { throwIfNoEntry: false });
    if (current && !current.isFile()) throw new Error("The TypeScript output path is not a regular file.");
  };
  const print = (diagnostics: readonly import("typescript").Diagnostic[]) => {
    const output = ts.formatDiagnostics(diagnostics, {
      getCurrentDirectory: () => process.cwd(),
      getCanonicalFileName: (file) => file,
      getNewLine: () => "\n",
    });
    if (output) process.stderr.write(output);
    return diagnostics.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  };
  const fail = (message: string) => {
    process.stderr.write(message + "\n");
    process.exitCode = 1;
  };

  try {
    let names = [job.source];
    let options: import("typescript").CompilerOptions = {
      module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022, outDir: job.outputRoot,
      noEmitOnError: true, skipLibCheck: true,
    };
    let references: readonly import("typescript").ProjectReference[] | undefined;
    if (job.config) {
      const loaded = ts.readConfigFile(job.config, ts.sys.readFile);
      if (loaded.error) { print([loaded.error]); process.exitCode = 1; return; }
      const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, path.dirname(job.config), undefined, job.config);
      if (print(parsed.errors)) { process.exitCode = 1; return; }
      ({ options, fileNames: names, projectReferences: references } = parsed);
    }
    if (job.run && (options.noEmit || options.emitDeclarationOnly || options.outFile ||
        options.module === ts.ModuleKind.AMD || options.module === ts.ModuleKind.System ||
        options.module === ts.ModuleKind.UMD)) {
      fail("This TypeScript project does not emit a directly runnable JavaScript file. Select an explicit run configuration.");
      return;
    }
    const optionsWithDefaults = { ...options, pretty: false };
    const host = options.incremental || options.composite
      ? ts.createIncrementalCompilerHost(optionsWithDefaults) : ts.createCompilerHost(optionsWithDefaults);
    const outputs = new Set<string>();
    const binaries = new Set<string>();
    const isSource = (name: string) => path.relative(job.source, name) === "";
    const write = host.writeFile.bind(host);
    host.writeFile = (name, text, bom, onError, sourceFiles, data) => {
      allowOutput(name);
      write(name, text, bom, onError, sourceFiles, data);
      const full = path.resolve(name);
      if (fs.statSync(full, { throwIfNoEntry: false })?.isFile()) {
        outputs.add(full);
        if (/\.(?:js|mjs|cjs)$/i.test(name) && sourceFiles?.some((source) => isSource(source.fileName)))
          binaries.add(full);
      }
    };
    const request = { rootNames: names, options: optionsWithDefaults, projectReferences: references, host };
    const compiler = options.incremental || options.composite
      ? ts.createIncrementalProgram(request) : ts.createProgram(request);
    const program = "getProgram" in compiler ? compiler.getProgram() : compiler;
    const source = program.getSourceFiles().find((file) => isSource(file.fileName));
    if (job.run && !source) {
      fail("The active file is not included in this TypeScript project. Select an explicit run configuration.");
      return;
    }
    const emitted = compiler.emit();
    if (print([...ts.getPreEmitDiagnostics(program), ...emitted.diagnostics])) {
      process.exitCode = 1;
      return;
    }
    if (job.run && binaries.size !== 1) {
      fail("This build did not identify one new JavaScript output for the active file. Select an explicit run configuration.");
      return;
    }
    if (!job.config) {
      fs.writeFileSync(path.join(job.scratch, "package.json"),
        JSON.stringify({ type: source?.impliedNodeFormat === ts.ModuleKind.ESNext ? "module" : "commonjs" }));
    }
    for (const file of [...outputs].slice(0, 40)) process.stdout.write(`Artifact: ${file}\n`);
    if (outputs.size > 40) process.stdout.write(`${outputs.size} total artifacts.\n`);
    fs.writeFileSync(job.manifest, JSON.stringify({ outputs: [...outputs], program: [...binaries][0] }), { flag: "wx" });
  } catch (error) {
    fail(error instanceof Error ? error.message : "The TypeScript compiler could not finish.");
  }
}
