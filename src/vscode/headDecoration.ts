import * as vscode from 'vscode';

const HEAD_SCHEME = 'junction-head';

export const headColor = (): vscode.ThemeColor => new vscode.ThemeColor('charts.green');

/** Marks a tree item as the checked-out branch. Tree labels can only be colored through a file decoration. */
export const headUri = (branch: string): vscode.Uri => vscode.Uri.from({ scheme: HEAD_SCHEME, path: `/${branch}` });

export const headDecorations: vscode.FileDecorationProvider = {
  provideFileDecoration: (uri) => (uri.scheme === HEAD_SCHEME ? { color: headColor() } : undefined),
};
