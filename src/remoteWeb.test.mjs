import test from "node:test";
import assert from "node:assert/strict";
import { remoteWebUrl } from "./remoteWeb.ts";

test("SSH and HTTPS remotes open their web page", () => {
  assert.equal(
    remoteWebUrl({ host: "github.com", project: "team/app", instance: null, origin: null }),
    "https://github.com/team/app",
  );
  assert.equal(
    remoteWebUrl({
      host: "github.com",
      project: "team/app",
      instance: null,
      origin: "https://github.com",
    }),
    "https://github.com/team/app",
  );
  assert.equal(
    remoteWebUrl({
      host: "gitlab.com",
      project: "group/sub/app",
      instance: "https://gitlab.com/",
      origin: null,
    }),
    "https://gitlab.com/group/sub/app",
  );
  assert.equal(
    remoteWebUrl({
      host: "git.company.test",
      project: "gitlab/team/app",
      instance: null,
      origin: "https://git.company.test:8443",
    }),
    "https://git.company.test:8443/gitlab/team/app",
  );
});

test("branch pages follow each service", () => {
  assert.equal(
    remoteWebUrl({ host: "github.com", project: "team/app", instance: null }, "feature/a b"),
    "https://github.com/team/app/tree/feature/a%20b",
  );
  assert.equal(
    remoteWebUrl(
      { host: "gitlab.com", project: "team/app", instance: "https://gitlab.com/" },
      "main",
    ),
    "https://gitlab.com/team/app/-/tree/main",
  );
  assert.equal(
    remoteWebUrl({ host: "bitbucket.org", project: "team/app", instance: null }, "main"),
    "https://bitbucket.org/team/app/src/main",
  );
  assert.equal(
    remoteWebUrl({ host: "git.example.org", project: "team/app", instance: null }, "main"),
    "https://git.example.org/team/app",
  );
});

test("SSH aliases and plain HTTP have no web page", () => {
  assert.equal(
    remoteWebUrl({ host: "company-alias", project: "team/app", instance: null, origin: null }),
    null,
  );
  assert.equal(
    remoteWebUrl({
      host: "git.example.org",
      project: "team/app",
      instance: null,
      origin: "http://git.example.org",
    }),
    null,
  );
});
