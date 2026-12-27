/** First line of the files in the folder that are not projects. Files without it are never overwritten. */
export const MARKER = '<!-- Written by Todoer. Changes to this file are not kept. -->';

/** README.md of the Markdown folder: the format description followed by how the folder itself behaves. */
export const readmeText = (format: string): string => `${MARKER}

${format.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim()}

## This folder

- Todoer applies your edits once no project file has changed for 2 seconds. Files saved within that time are handled together.
- Then look for \`Problems.md\`. It lists what was not applied, with file and line. When it does not exist, everything was applied.
- A file with problems keeps your text and is not updated until they are solved. To drop your edits and get the current version, delete the file; it is written again within seconds.
- Read the file again after each save: the app rewrites it, gives new tasks an id and changes \`rev\`.
- Save as UTF-8. In Windows PowerShell 5.1 add \`-Encoding utf8\` to \`Set-Content\`.
- A file is named after its project. To rename one, change \`name\` inside it; the file name follows.
- \`People.md\` tells about the people of all projects: when the user was last in touch, what for, and what to do next time. It is only for reading. It exists when there is a section for people.
- Archived projects have no file. Other files in this folder are ignored.
`;

export const peopleText = (people: string): string => `${MARKER}

# People

${people}`;

export interface FolderProblem {
  file: string;
  /** 1 when it is not about one line. */
  line: number;
  message: string;
  /** The edit is valid but deletes a lot and waits for an answer. */
  needsConfirmation?: true;
}

export function problemsText(problems: readonly FolderProblem[]): string {
  const files = [...new Set(problems.map((p) => p.file))];
  const blocks = files.map((file) => [
    `## ${file}`, '', ...problems.filter((p) => p.file === file).map((p) => `- Line ${p.line}: ${p.message.replace(/\s*[\r\n]+\s*/g, ' ')}`),
  ].join('\n'));
  return `${MARKER}

# Problems

These edits were not applied. Correct the lines and save the file; this list then changes by itself.
To drop your edits in a file and get the current version, delete that file; it is written again.

${blocks.join('\n\n')}
`;
}
