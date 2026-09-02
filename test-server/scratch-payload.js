
async function runTests() {
  const failures = [];

  async function assertError(name, promise, expectedCategory, expectedCode) {
    try {
      const result = await promise;
      if (result.success === false) {
          if (expectedCategory && result.category !== expectedCategory) {
            failures.push(`${name} failed: Expected category ${expectedCategory}, got ${result.category}. Error: ${result.error}`);
          }
          if (expectedCode && result.code !== expectedCode) {
            failures.push(`${name} failed: Expected code ${expectedCode}, got ${result.code}. Error: ${result.error}`);
          }
      } else {
          failures.push(`${name} failed: Expected error but got success.`);
      }
    } catch (e) {
      failures.push(`${name} failed: Code mode threw an exception: ${e.message}`);
    }
  }

  // --- ftsMatchInfo ---

  try {
    const matchInfo = await sqlite.text.ftsMatchInfo({ table: "test_articles_fts", query: "database" });
    if (matchInfo.success === false) {
       failures.push(`ftsMatchInfo happy path failed: ${matchInfo.error}`);
    } else if (!matchInfo.results || matchInfo.results.length === 0) {
      failures.push("ftsMatchInfo happy path failed: No results returned.");
    } else {
      const first = matchInfo.results[0];
      if (first.score === undefined) failures.push("ftsMatchInfo happy path failed: No score property.");
    }
  } catch (e) {
    failures.push(`ftsMatchInfo happy path threw: ${e.message}`);
  }

  // Domain error: table not found
  await assertError(
    "ftsMatchInfo table not found",
    sqlite.text.ftsMatchInfo({ table: "invalid_table", query: "database" }),
    "resource",
    "TABLE_NOT_FOUND"
  );

  // Domain error: not an FTS table
  await assertError(
    "ftsMatchInfo not FTS table",
    sqlite.text.ftsMatchInfo({ table: "test_articles", query: "database" }),
    "validation",
    "VALIDATION_ERROR" 
  );

  // Edge case: empty query returns 0 score
  try {
    const empty = await sqlite.text.ftsMatchInfo({ table: "test_articles_fts", query: "" });
    if (empty.success === false) failures.push("ftsMatchInfo empty query failed");
  } catch(e) {}

  // --- ftsHeadline ---

  try {
    const headline = await sqlite.text.ftsHeadline({ 
      table: "test_articles_fts", 
      query: "database", 
      startSel: "<b>", 
      stopSel: "</b>", 
      snippetWords: 5 
    });
    if (headline.success === false) {
      failures.push(`ftsHeadline happy path failed: ${headline.error}`);
    } else if (!headline.results || headline.results.length === 0) {
      failures.push("ftsHeadline happy path failed: No results returned.");
    } else {
      const first = headline.results[0];
      if (!first.snippet || !first.snippet.includes("<b>") || !first.snippet.includes("</b>")) {
        failures.push("ftsHeadline happy path failed: Missing startSel/stopSel in snippet.");
      }
    }
  } catch (e) {
    failures.push(`ftsHeadline happy path threw: ${e.message}`);
  }

  // Domain error: table not found
  await assertError(
    "ftsHeadline table not found",
    sqlite.text.ftsHeadline({ table: "invalid_table", query: "database" }),
    "resource",
    "TABLE_NOT_FOUND"
  );

  // Domain error: not an FTS table
  await assertError(
    "ftsHeadline not FTS table",
    sqlite.text.ftsHeadline({ table: "test_articles", query: "database" }),
    "validation",
    "VALIDATION_ERROR"
  );

  // Edge case: zero snippet words
  await assertError(
    "ftsHeadline zero snippet words",
    sqlite.text.ftsHeadline({ table: "test_articles_fts", query: "database", snippetWords: 0 }),
    "validation",
    "VALIDATION_ERROR"
  );
  
  // Edge case: complex query
  try {
    const complex = await sqlite.text.ftsHeadline({ 
      table: "test_articles_fts", 
      query: "database OR search NOT ai AND (some OR other)",
      startSel: "**",
      stopSel: "**",
      snippetWords: 3
    });
    if (complex.success === false) {
       failures.push(`ftsHeadline complex query failed: ${complex.error}`);
    }
  } catch (e) {
    failures.push(`ftsHeadline complex query threw: ${e.message}`);
  }

  // High Concurrency test
  try {
    const promises = [];
    for(let i=0; i<10; i++) {
       promises.push(sqlite.text.ftsMatchInfo({ table: "test_articles_fts", query: "data*" }));
       promises.push(sqlite.text.ftsHeadline({ table: "test_articles_fts", query: "data*", snippetWords: 5 }));
    }
    await Promise.all(promises);
  } catch (e) {
    failures.push(`High concurrency test failed: ${e.message}`);
  }

  return { failures };
}

return await runTests();
