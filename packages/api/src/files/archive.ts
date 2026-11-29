import { FileContext, FileSources, mapModelToAzureConfig } from 'librechat-data-provider';
import type { AppConfig, IUser } from '@librechat/data-schemas';
import { validateEndpointURL } from '~/auth/domain';
import { constructAzureURL } from '~/utils/azure';
import { isUserProvided } from '~/utils/common';
import { resolveHeaders } from '~/utils/env';

export class ArchivedFileUnavailableError extends Error {
  readonly status = 403 as const;
  constructor() {
    super('Archived file storage is unavailable');
    this.name = 'ArchivedFileUnavailableError';
  }
}

type ArchivedFile = {
  source?: string;
  file_id: string;
  filepath?: string;
  model?: string | null;
  type?: string;
  context?: string | null;
  user?: { toString(): string } | string | null;
};

type Connection = {
  apiKey: string;
  baseURL: string;
  defaultHeaders?: Record<string, string>;
  defaultQuery?: Record<string, string>;
};

type Dependencies = {
  env: NodeJS.ProcessEnv;
  getUserKeyValues: (scope: {
    userId: string;
    name: string;
    activeOnly: true;
  }) => Promise<{ apiKey?: string; baseURL?: string }>;
};

/** Older image uploads stored a local copy in place of the original provider URL. */
export function getArchivedLocalImagePath(file: ArchivedFile, userId: string): string | undefined {
  if (
    file.user?.toString() !== userId ||
    (file.source !== FileSources.openai && file.source !== FileSources.azure) ||
    !file.type?.startsWith('image/')
  ) {
    return;
  }
  const prefix = `/images/${encodeURIComponent(userId)}/`;
  if (!file.filepath?.startsWith(prefix)) return;
  try {
    const filename = decodeURIComponent(file.filepath.slice(prefix.length));
    if (
      filename &&
      filename !== '.' &&
      filename !== '..' &&
      !filename.includes('/') &&
      !filename.includes('\\') &&
      !filename.includes('\0')
    ) {
      return file.filepath;
    }
  } catch {
    // Invalid path encoding is not a local copy.
  }
}

/** The stored path verifies the configured resource; it is never a transport URL. */
function matchesStoredFile(
  baseURL: string,
  file: ArchivedFile,
  userId: string,
  allowLocalCopy = false,
): boolean {
  try {
    const base = new URL(baseURL);
    if (
      !['https:', 'http:'].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    ) {
      return false;
    }
    // The upload record lost its remote path when the local copy was written. Only an
    // operator-configured provider origin can be used in its place, never a user's URL.
    if (
      allowLocalCopy &&
      file.context === FileContext.assistants &&
      getArchivedLocalImagePath(file, userId)
    ) {
      return true;
    }
    const stored = new URL(file.filepath ?? '');
    if (base.origin !== stored.origin) {
      return false;
    }
    const filesPath = `${base.pathname.replace(/\/+$/, '')}/files/`;
    const outputPath = `${filesPath}${userId}/${file.file_id}`;
    return (
      stored.pathname === `${filesPath}${file.file_id}` ||
      stored.pathname === outputPath ||
      stored.pathname.startsWith(`${outputPath}/`)
    );
  } catch {
    return false;
  }
}

async function resolveArchivedFileConnection(
  req: { user: Partial<IUser> & { id: string }; config?: AppConfig },
  file: ArchivedFile,
  deps: Dependencies,
): Promise<Connection> {
  const userId = req.user.id;
  if (
    file.user?.toString() !== userId ||
    !/^[A-Za-z0-9_-]{1,512}$/.test(file.file_id) ||
    (file.source !== FileSources.openai && file.source !== FileSources.azure)
  ) {
    throw new ArchivedFileUnavailableError();
  }

  const azure = file.source === FileSources.azure;
  const config = req.config?.endpoints?.azureOpenAI;
  if (azure && file.model && config?.modelGroupMap?.[file.model] && config.groupMap) {
    const {
      azureOptions,
      baseURL: template,
      headers,
    } = mapModelToAzureConfig({
      modelName: file.model,
      modelGroupMap: config.modelGroupMap,
      groupMap: config.groupMap,
    });
    const baseURL = constructAzureURL({
      baseURL: template ?? 'https://${INSTANCE_NAME}.openai.azure.com/openai',
      azureOptions,
    });
    const { azureOpenAIApiKey: apiKey, azureOpenAIApiVersion: version } = azureOptions;
    if (
      apiKey &&
      !isUserProvided(apiKey) &&
      version &&
      matchesStoredFile(baseURL, file, userId, true)
    ) {
      return {
        apiKey,
        baseURL,
        defaultQuery: { 'api-version': version },
        defaultHeaders: {
          ...resolveHeaders({ headers, user: req.user, stripUnresolved: true }),
          'api-key': apiKey,
        },
      };
    }
  }

  const { env } = deps;
  // Older provider files may belong to a different project or proxy than ordinary chat.
  let apiKey = azure ? env.AZURE_ASSISTANTS_API_KEY : env.ASSISTANTS_API_KEY;
  let baseURL = azure ? env.AZURE_ASSISTANTS_BASE_URL : env.ASSISTANTS_BASE_URL;
  const userProvidesKey = isUserProvided(apiKey);
  const userProvidesURL = isUserProvided(baseURL);
  if (userProvidesURL && !userProvidesKey) {
    throw new ArchivedFileUnavailableError();
  }
  if (userProvidesKey) {
    const name = azure ? 'azureAssistants' : 'assistants';
    const values = await deps.getUserKeyValues({ userId, name, activeOnly: true });
    apiKey = values.apiKey;
    if (userProvidesURL) baseURL = values.baseURL;
  }
  if (!azure && !userProvidesURL) baseURL ||= 'https://api.openai.com/v1';
  if (
    !apiKey ||
    isUserProvided(apiKey) ||
    !baseURL ||
    !matchesStoredFile(baseURL, file, userId, !userProvidesURL)
  ) {
    throw new ArchivedFileUnavailableError();
  }
  if (userProvidesURL) {
    await validateEndpointURL(baseURL, file.source, req.config?.endpoints?.allowedAddresses);
  }
  return { apiKey, baseURL };
}

/** For authorized, persisted provider files only. No provider thread or assistant is needed. */
export async function getArchivedFileConnection(
  req: Parameters<typeof resolveArchivedFileConnection>[0],
  file: ArchivedFile,
  deps: Dependencies,
): Promise<Connection> {
  try {
    return await resolveArchivedFileConnection(req, file, deps);
  } catch (error) {
    if (error instanceof ArchivedFileUnavailableError) throw error;
    throw new ArchivedFileUnavailableError();
  }
}
