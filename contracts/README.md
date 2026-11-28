# API contract fixtures

Byte-identical copies of fixtures owned by the frontend repository, og-lab-fe,
taken from its commit `895efa5` ("Add the live class v1 contract"):

- `live/v1/`: the whole folder, its `README.md` included, for
  `POST /academy/live-classes/{id}/join`.
- `academy/v1/live-classes.*.json`: the academy v1 fixtures for
  `GET /academy/live-classes`.
- `auth/v1/unauthorized.json`: the 401 body every authenticated route reuses.

Do not edit these files here. A contract change is made in og-lab-fe first and
copied again, so `cmp` against the frontend's copy stays clean. Only tests read
them: the route tests compare statuses, pinned headers and bodies with these
fixtures. Production code never imports them, because
`live/v1/join.default.json` holds a JWT-shaped fake signature.
