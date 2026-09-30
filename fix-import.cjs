const fs = require('fs');
let code = fs.readFileSync('src/adapters/sqlite-native/tools/spatialite/import.ts', 'utf8');

code = code.replace(/obj\.type/g, "obj['type']");
code = code.replace(/obj\.features/g, "obj['features']");
code = code.replace(/obj\.geometry/g, "obj['geometry']");
code = code.replace(/obj\.properties/g, "obj['properties']");
code = code.replace(/obj\.coordinates/g, "obj['coordinates']");

code = code.replace(/fRec\.type/g, "fRec['type']");
code = code.replace(/fRec\.geometry/g, "fRec['geometry']");
code = code.replace(/fRec\.properties/g, "fRec['properties']");

code = code.replace(/finalValue\.type/g, "finalValue['type']");
code = code.replace(/finalValue\.data/g, "finalValue['data']");

fs.writeFileSync('src/adapters/sqlite-native/tools/spatialite/import.ts', code);
console.log('Fixed!');
