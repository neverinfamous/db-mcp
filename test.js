const search = '%test%';
const regexStr = '^' + search.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.') + '$';
console.log(regexStr);
const regex = new RegExp(regexStr, 'i');
console.log(regex.test('test_users'));
