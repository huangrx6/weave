const DATABASE_NAME = 'pi-studio-composer-state';
const DATABASE_VERSION = 1;
export const STORE_NAME = 'snapshots';

export function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    };
    request.onerror = () => reject(request.error || new Error('无法打开本地输入状态'));
    request.onblocked = () => reject(new Error('本地输入状态正在升级，请稍后重试'));
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

export function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('本地输入状态写入失败'));
    transaction.onabort = () => reject(transaction.error || new Error('本地输入状态写入已取消'));
  });
}
