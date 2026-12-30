---
id: the-federation-tag-test-fails-under-load
title: The federation test about tags fails now and then under load
status: backlog
type: fix
domain: remote
related:
  - group-settings-converge-by-last-change
tags:
  - tests
  - federation
---
# The federation test about tags fails now and then under load

`server/test/federationEndToEnd.test.ts`, "a request for another member's
session or naming a member is answered by that member": the session on B
carries tag id 1 where the test expects 5, the id B's list gave a moment before.
It passes alone every time and fails about once in several runs of the whole
suite, also on the code from before the Claude driver.

B's tag of that name seems to change its id between the two requests, while the
shared tags converge. Whether only the test is impatient, or a session can
really be left with a tag id that is gone, is not known. Find that out before
making the test wait.
