# patient-risk-scoring

Reads a paginated patient API that sometimes fails, scores each patient's risk from blood
pressure, temperature and age, and lists who is high risk, who has a fever and whose data is
bad. All of the data is simulated.

Work in progress: this commit is the project setup. The scoring, the API client and the tests
come next.

## Setup

Needs Node 22.18 or newer.

```sh
npm install
cp .env.example .env   # then put the API key in .env
```

The key is read from the environment only. `.env` and every saved API reply (`runs/`) are
git-ignored.
