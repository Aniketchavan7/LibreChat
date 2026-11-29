const OpenAI = require('openai');
const {
  ArchivedFileUnavailableError,
  getArchivedFileConnection,
  getProxyDispatcher,
} = require('@librechat/api');
const { getUserKeyValues } = require('~/models');

async function getClient(req, file) {
  const connection = await getArchivedFileConnection(req, file, {
    env: process.env,
    getUserKeyValues,
  });
  const dispatcher = getProxyDispatcher(process.env.PROXY);
  return new OpenAI({
    ...connection,
    organization: process.env.OPENAI_ORGANIZATION,
    ...(dispatcher && { fetchOptions: { dispatcher } }),
  });
}

async function deleteOpenAIFile(req, file, _client, onDelete) {
  const client = await getClient(req, file);
  onDelete?.();
  let result;
  try {
    result = await client.files.delete(file.file_id);
  } catch (error) {
    // The configured key may now target another project. A provider 404 cannot prove erasure.
    if (error?.status !== 404) throw error;
    throw new ArchivedFileUnavailableError();
  }
  if (!result.deleted) {
    throw new Error('Provider did not confirm file deletion');
  }
}

async function getOpenAIFileStream(req, file) {
  const client = await getClient(req, file);
  return await client.files.content(file.file_id);
}

module.exports = { deleteOpenAIFile, getOpenAIFileStream };
