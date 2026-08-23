import parser from 'sqlite-parser';
try {
  console.log(JSON.stringify(parser('SELECT "load_extension"(\'foo\')')));
} catch (e) {
  console.log("Error:", e.message);
}
