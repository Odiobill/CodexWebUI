import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { it, expect } from "vitest"
import { openStore } from "../../src/server/store.js"
import { createReviewers } from "../../src/server/reviewers.js"

it("migrates version six and persists reviewers independently of models until project replacement", () => {
  const dir = mkdtempSync(join(tmpdir(),"review-"))
  let db = openStore(dir)
  try {
    db.exec(`DROP TRIGGER invalidate_artifacts; DROP TABLE artifacts;
      DROP TABLE owner_settings; DROP TRIGGER invalidate_reviewers; DROP TABLE reviewer_choices; PRAGMA user_version=6`)
    db.prepare("INSERT INTO projects VALUES (?,?,?,?,?,?)").run("p","A",dir,dir,"1","2")
    db.close()
    db = openStore(dir)
    const target = {projectId:"p",threadId:"t"}
    expect(createReviewers(db).get(target)).toEqual({choice:null,revision:0})
    createReviewers(db).set(target,0,"user")
    db.close()
    db = openStore(dir)
    const store = createReviewers(db)
    expect(store.get(target)).toEqual({choice:"user",revision:1})
    db.exec("UPDATE projects SET name='B'")
    expect(store.get(target).choice).toBe("user")
    db.exec("UPDATE projects SET inode='3'")
    expect(store.get(target).choice).toBeNull()
    store.set(target,store.get(target).revision,"auto_review")
    db.exec("DELETE FROM projects")
    expect(store.get(target).revision).toBe(0)
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}) }
})
