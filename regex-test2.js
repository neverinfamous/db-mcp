const moduleName1 = "[my_module]".replace(/^["'`\[]|["'`\]]$/g, "");
const moduleName2 = '"my_module"'.replace(/^["'`\[]|["'`\]]$/g, "");
console.log("1:", moduleName1);
console.log("2:", moduleName2);
