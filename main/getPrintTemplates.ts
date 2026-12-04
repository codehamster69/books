import fs from 'fs/promises';
import path from 'path';
import { TemplateFile } from 'utils/types';

export async function getTemplates(posTemplateWidth?: number) {
  const paths = await getPrintTemplatePaths();
  if (!paths) {
    return [];
  }

  const templates: TemplateFile[] = [];
  for (const file of paths.files) {
    const filePath = path.join(paths.root, file);
    const template = await fs.readFile(filePath, 'utf-8');
    const { mtime } = await fs.stat(filePath);
    const width =
      file?.split('-')[1]?.split('.')[0] === 'POS' ? posTemplateWidth ?? 0 : 0;
    const height = file?.split('-')[1]?.split('.')[0] === 'POS' ? 22 : 0;
    // Indian CTS-2010 cheque leaf: 8 x 3.67 inches.
    const isCheque = file.startsWith('Cheque.');

    templates.push({
      template,
      file,
      modified: mtime.toISOString(),
      width: isCheque ? 20.32 : width,
      height: isCheque ? 9.32 : height,
    });
  }

  return templates;
}

async function getPrintTemplatePaths(): Promise<{
  files: string[];
  root: string;
} | null> {
  let root = path.join(process.resourcesPath, `../templates`);

  try {
    const files = await fs.readdir(root);
    return { files, root };
  } catch {
    root = path.join(__dirname, '..', '..', `templates`);
  }

  try {
    const files = await fs.readdir(root);
    return { files, root };
  } catch {
    return null;
  }
}
