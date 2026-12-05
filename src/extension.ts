import * as fs from "fs/promises";
import * as path from "path";
import * as vscode from "vscode";
import Configuration, { namespace as configNamespace, Section } from "./Configuration";
import { DotfilesFileSystemProvider, keyOf, scheme } from "./DotfilesFileSystemProvider";
import { appliesToPlatform, filterFiles } from "./platform";
import { SettingsLensProvider } from "./SettingsLensProvider";

const outputChannel = vscode.window.createOutputChannel(configNamespace);
const log = (msg: string) => outputChannel.appendLine(msg);

// Writes one dotfiles.files entry to the real filesystem, offering to create it
// when it doesn't exist yet. Returns whether the file was written.
async function applyFile(directory: string, file: string, content: string): Promise<boolean> {
	const filePath = path.join(directory, file);
	try {
		await fs.stat(filePath);
	} catch (err) {
		switch (await vscode.window.showWarningMessage(`${filePath} does not exist: ${err}`, "Create")) {
			case "Create":
				break;
			default:
				return false;
		}
	}
	try {
		await fs.mkdir(path.dirname(filePath), { recursive: true });
		await fs.writeFile(filePath, content);
		outputChannel.appendLine(`${new Date().toLocaleString()}: wrote ${filePath}`);
		return true;
	} catch (err) {
		vscode.window.showWarningMessage(`${filePath} was not written: ${err}`);
		return false;
	}
}

async function apply() {
	const configuration = new Configuration(configNamespace, log);
	const directory = configuration.getDirectoryPath();
	for (const [file, content] of Object.entries(filterFiles(configuration.getFiles()))) {
		await applyFile(directory, file, content);
	}
	await updateUnappliedContext();
}

// The dotfiles.files key that a virtual document represents, if it applies here.
function keyOfDocument(uri: vscode.Uri | undefined, files: { [key: string]: string; }): string | undefined {
	if (uri?.scheme !== scheme) {
		return undefined;
	}
	const key = keyOf(uri);
	return Object.hasOwn(files, key) && appliesToPlatform(key) ? key : undefined;
}

async function applyCurrent(uri?: vscode.Uri) {
	const configuration = new Configuration(configNamespace, log);
	const files = configuration.getFiles();
	const key = keyOfDocument(uri ?? vscode.window.activeTextEditor?.document.uri, files);
	if (key === undefined) {
		return;
	}
	await applyFile(configuration.getDirectoryPath(), key, files[key]);
	await updateUnappliedContext();
}

// Sets the context key that shows the apply button: the active editor is a
// dotfiles: document whose content in settings differs from the file on disk.
async function updateUnappliedContext() {
	const configuration = new Configuration(configNamespace, log);
	const files = configuration.getFiles();
	const key = keyOfDocument(vscode.window.activeTextEditor?.document.uri, files);
	let unapplied = false;
	if (key !== undefined) {
		try {
			unapplied = await fs.readFile(path.join(configuration.getDirectoryPath(), key), "utf8") !== files[key];
		} catch {
			unapplied = true; // missing or unreadable on disk
		}
	}
	await vscode.commands.executeCommand("setContext", "dotfiles.unapplied", unapplied);
}

function didSave(doc: vscode.TextDocument) {
	const configuration = new Configuration(configNamespace, log);
	if (!configuration.shouldAutoUpdate()) {
		return;
	}
	if (doc.uri.scheme !== "file") {
		return;
	}
	const directory = configuration.getDirectoryPath();
	const relativePath = path.relative(directory, doc.uri.fsPath);
	if (relativePath === "" || relativePath === ".." || relativePath.startsWith(".." + path.sep) || path.isAbsolute(relativePath)) {
		return;
	}
	const files = configuration.getFiles();
	if (!appliesToPlatform(relativePath) || !Object.hasOwn(files, relativePath)) {
		outputChannel.appendLine(`${new Date().toLocaleString()}: file ${relativePath} in ${directory} not found in settings`);
		return;
	}
	files[relativePath] = doc.getText();
	configuration.setFiles(files);
	outputChannel.appendLine(`${new Date().toLocaleString()}: updated ${relativePath}`);
}

function browse() {
	const uri = vscode.Uri.from({ scheme, path: "/" });
	if (vscode.workspace.workspaceFolders?.some(folder => folder.uri.scheme === scheme)) {
		return;
	}
	vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri, name: configNamespace });
}

export function activate(context: vscode.ExtensionContext) {
	const configuration = new Configuration(configNamespace, log);
	const fileSystemProvider = new DotfilesFileSystemProvider(configuration);
	context.subscriptions.push(
		vscode.commands.registerCommand("dotfiles.apply", apply),
		vscode.commands.registerCommand("dotfiles.applyFile", applyCurrent),
		vscode.commands.registerCommand("dotfiles.browse", browse),
		vscode.window.onDidChangeActiveTextEditor(updateUnappliedContext),
		vscode.workspace.onDidChangeTextDocument(e => {
			if (e.document === vscode.window.activeTextEditor?.document) {
				updateUnappliedContext();
			}
		}),
		vscode.workspace.registerFileSystemProvider(scheme, fileSystemProvider, { isCaseSensitive: true }),
		vscode.workspace.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(`${configNamespace}.${Section.files}`)) {
				fileSystemProvider.handleConfigurationChange();
			}
			if (e.affectsConfiguration(configNamespace)) {
				updateUnappliedContext();
			}
		}),
		vscode.workspace.onDidSaveTextDocument(didSave),
		vscode.workspace.onDidSaveTextDocument(updateUnappliedContext),
		vscode.languages.registerCodeLensProvider(
			{
				language: 'jsonc',
				pattern: '**/settings.json',
			},
			new SettingsLensProvider(`${configNamespace}.${Section.files}`, () => configuration.getDirectoryPath()),
		)
	);
	updateUnappliedContext();
	if (configuration.shouldAutoUpdate()) {
		apply();
	}
}

export function deactivate() { }
