// Placeholder: proves the page can reach the Worker. Real UI comes next.
const app = document.querySelector<HTMLElement>("#app")!;

fetch("/api/health")
  .then((r) => r.json())
  .then((data) => {
    app.textContent = `Worker OK: ${JSON.stringify(data)}`;
  })
  .catch((err) => {
    app.textContent = `Worker error: ${err}`;
  });
