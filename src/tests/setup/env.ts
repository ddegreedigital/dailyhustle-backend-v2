// Tests never report to New Relic: the agent's background reporter crashes
// Jest when many test files run in one process.
process.env.NEW_RELIC_ENABLED = "false";
process.env.NEW_RELIC_NO_CONFIG_FILE = "true";
