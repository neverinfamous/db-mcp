## Code Mode Integration Testing

> **Instructions**: You must execute all tests using `sqlite_execute_code`.
> 1. Verify Code Mode sandbox isolation. Ensure no unauthorized modules can be loaded and memory limits are respected.
> 2. Test complex logic execution and JS-to-SQLite type fidelity (e.g. Buffers, Date objects, nulls).
> 3. Ensure the return types exactly match the `sqlite` backend engine's guarantees and proper structured domain errors are returned.
