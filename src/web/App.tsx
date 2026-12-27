export function App() {
  return (
    <main>
      <h1>Codex Web UI</h1>
      <form>
        <label htmlFor="password">Owner password</label>
        <input id="password" type="password" autoComplete="current-password" disabled />
        <button type="submit" disabled>Sign in</button>
      </form>
    </main>
  )
}
