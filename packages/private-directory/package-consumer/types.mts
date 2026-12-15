import {
  createLinuxPrivateDirectory, createWindowsNtfsPrivateDirectory, PrivateDirectoryError,
  type PrivateDirectoryOptions, type PrivateDirectorySnapshot, type PrivateDirectoryErrorCode, type PrivateDirectory,
} from '@openge/forge-private-directory';

export async function inspect(options: PrivateDirectoryOptions, linux: boolean): Promise<string | PrivateDirectoryErrorCode> {
  const guard: PrivateDirectory = await (linux ? createLinuxPrivateDirectory() : createWindowsNtfsPrivateDirectory());
  try {
    const state: PrivateDirectorySnapshot = await guard.verify(options);
    await state.verify(options.signal);
    return state.path;
  } catch (error) {
    if (error instanceof PrivateDirectoryError) return error.code;
    throw error;
  }
}
