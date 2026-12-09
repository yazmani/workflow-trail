/**
 * Stands in for the `vscode` module, which only exists inside VS Code, so host code can be unit-tested.
 * It holds just what that code touches outside the parts a test hands in as fakes.
 */
export const Uri = {
  joinPath: (base: { path: string }, ...parts: string[]) => {
    const joined = [base.path, ...parts].join('/');
    return { path: joined, toString: () => joined };
  },
};
