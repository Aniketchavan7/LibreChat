import { FileContext, FileSources } from 'librechat-data-provider';
import { getArchivedFileConnection, getArchivedLocalImagePath } from './archive';

const req = { user: { id: 'owner' } };
const archived = {
  user: 'owner',
  source: FileSources.openai,
  file_id: 'file-archive',
  filepath: 'https://api.openai.com/v1/files/owner/file-archive/result.txt',
};

it('resolves an old file against its original Files connection without requiring a model', async () => {
  const getUserKeyValues = jest.fn();
  await expect(
    getArchivedFileConnection(req, archived, {
      env: { ASSISTANTS_API_KEY: 'archive-key', OPENAI_API_KEY: 'chat-key' },
      getUserKeyValues,
    }),
  ).resolves.toEqual({ apiKey: 'archive-key', baseURL: 'https://api.openai.com/v1' });
  expect(getUserKeyValues).not.toHaveBeenCalled();
});

it('reads only the owner’s active archived credentials', async () => {
  const getUserKeyValues = jest.fn().mockResolvedValue({ apiKey: 'user-key' });
  await expect(
    getArchivedFileConnection(req, archived, {
      env: { ASSISTANTS_API_KEY: 'user_provided' },
      getUserKeyValues,
    }),
  ).resolves.toMatchObject({ apiKey: 'user-key' });
  expect(getUserKeyValues).toHaveBeenCalledWith({
    userId: 'owner',
    name: 'assistants',
    activeOnly: true,
  });
  getUserKeyValues.mockClear();
  await expect(
    getArchivedFileConnection({ user: { id: 'viewer' } }, archived, {
      env: { ASSISTANTS_API_KEY: 'user_provided' },
      getUserKeyValues,
    }),
  ).rejects.toThrow('Archived file storage is unavailable');
  expect(getUserKeyValues).not.toHaveBeenCalled();
});

it('does not follow the stored URL or fall back to ordinary chat credentials', async () => {
  const getUserKeyValues = jest.fn();
  const differentHost = { ...archived, filepath: 'https://wrong.example/v1/files/file-archive' };
  await expect(
    getArchivedFileConnection(req, differentHost, {
      env: { ASSISTANTS_API_KEY: 'archive-key' },
      getUserKeyValues,
    }),
  ).rejects.toThrow('Archived file storage is unavailable');
  await expect(
    getArchivedFileConnection(req, archived, {
      env: { OPENAI_API_KEY: 'chat-key' },
      getUserKeyValues,
    }),
  ).rejects.toThrow('Archived file storage is unavailable');
});

it('uses the local owner image copy without interpreting arbitrary paths as storage', () => {
  const file = { ...archived, type: 'image/png', filepath: '/images/owner/copy.png' };
  expect(getArchivedLocalImagePath(file, 'owner')).toBe(file.filepath);
  expect(getArchivedLocalImagePath(file, 'viewer')).toBeUndefined();
  expect(
    getArchivedLocalImagePath({ ...file, filepath: '/images/owner/%2e%2e%2fsecret.png' }, 'owner'),
  ).toBeUndefined();
});

it('uses the configured resource for a historical dual-storage image, never a user URL', async () => {
  const file = {
    ...archived,
    context: FileContext.assistants,
    type: 'image/png',
    filepath: '/images/owner/copy.png',
  };
  const getUserKeyValues = jest.fn().mockResolvedValue({
    apiKey: 'archive-key',
    baseURL: 'https://example.com/v1',
  });
  await expect(
    getArchivedFileConnection(req, file, {
      env: { ASSISTANTS_API_KEY: 'archive-key' },
      getUserKeyValues,
    }),
  ).resolves.toMatchObject({ baseURL: 'https://api.openai.com/v1' });
  await expect(
    getArchivedFileConnection(req, file, {
      env: { ASSISTANTS_API_KEY: 'user_provided', ASSISTANTS_BASE_URL: 'user_provided' },
      getUserKeyValues,
    }),
  ).rejects.toThrow('Archived file storage is unavailable');
});
