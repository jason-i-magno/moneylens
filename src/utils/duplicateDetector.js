const key = (date, amount, description, isCredit) => `${date}|${amount}|${isCredit ? 'in' : 'out'}|${(description || '').toLowerCase()}`;

// Marks rows that look already imported: the same date, amount, direction and description as an existing
// transaction, or as a row of an earlier file in this import (two exports of one account that overlap).
// Rows alike within one file are separate purchases, so a file's nth such row is a duplicate only when an
// earlier file of the same profile has n of them too. `fileIndex` says which file a row came from.
export function findDuplicates(newTransactions, existingTransactions) {
  const existingSet = new Set(existingTransactions.map((tx) => key(tx.date, tx.amount, tx.name, tx.type === 'credit')));

  const earlier = new Map(); // profile and row key → the most any one earlier file has
  const inFile = new Map(); // the same, for the file being read
  let file;
  return newTransactions.map((tx) => {
    if (tx.fileIndex !== file) {
      for (const [k, n] of inFile) earlier.set(k, Math.max(n, earlier.get(k) || 0));
      inFile.clear();
      file = tx.fileIndex;
    }
    const rowKey = key(tx.date, tx.amount, tx.description, tx.isDebit === false);
    const batchKey = `${tx.profileId || ''}|${rowKey}`;
    const n = (inFile.get(batchKey) || 0) + 1;
    inFile.set(batchKey, n);
    return { ...tx, isDuplicate: existingSet.has(rowKey) || n <= (earlier.get(batchKey) || 0) };
  });
}
