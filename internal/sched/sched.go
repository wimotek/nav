// Package sched runs persisted maintenance tasks. Job bodies are injected by
// the API layer so this package has no dependency on probing or metadata code.
package sched

import (
	"fmt"
	"sync"
	"time"

	"nav/internal/data"
	"nav/internal/model"

	"github.com/robfig/cron/v3"
)

type Job func() (string, error)

type Runner struct {
	db    *data.DB
	cron  *cron.Cron
	mu    sync.Mutex
	jobs  map[string]Job
	ids   map[int64]cron.EntryID
	tasks map[int64]model.Task
}

func New(db *data.DB) *Runner {
	return &Runner{
		db: db, cron: cron.New(), // standard 5-field expressions
		jobs: map[string]Job{}, ids: map[int64]cron.EntryID{}, tasks: map[int64]model.Task{},
	}
}

func (r *Runner) Register(kind string, job Job) { r.jobs[kind] = job }

func (r *Runner) Start() error {
	tasks, err := r.db.ListTasks()
	if err != nil {
		return err
	}
	for _, t := range tasks {
		r.tasks[t.ID] = t
		if !t.Enabled {
			continue
		}
		if err := r.schedule(t); err != nil {
			return err
		}
	}
	r.cron.Start()
	return nil
}

func (r *Runner) schedule(t model.Task) error {
	job, ok := r.jobs[t.Kind]
	if !ok {
		job = func() (string, error) { return "no handler registered", nil }
	}
	id, err := r.cron.AddFunc(t.Cron, func() { _, _ = r.execute(t.ID, job) })
	if err != nil {
		return fmt.Errorf("task %s: %w", t.Name, err)
	}
	r.mu.Lock()
	if old, ok := r.ids[t.ID]; ok {
		r.cron.Remove(old)
	}
	r.ids[t.ID] = id
	r.mu.Unlock()
	return nil
}

func (r *Runner) execute(id int64, job Job) (string, error) {
	runID := r.db.StartRun(id)
	detail, err := job()
	status := "ok"
	if err != nil {
		status = "failed"
		detail = err.Error()
	}
	r.db.FinishRun(runID, status, detail)
	return detail, err
}

func (r *Runner) RunNow(kind string) (string, error) {
	job, ok := r.jobs[kind]
	if !ok {
		return "", fmt.Errorf("unknown task %s", kind)
	}
	runID := r.db.StartRun(0)
	detail, err := job()
	status := "ok"
	if err != nil {
		status = "failed"
		detail = err.Error()
	}
	r.db.FinishRun(runID, status, detail)
	return detail, err
}

func (r *Runner) Reload() error {
	r.mu.Lock()
	for _, id := range r.ids {
		r.cron.Remove(id)
	}
	r.ids = map[int64]cron.EntryID{}
	r.mu.Unlock()
	return r.Start()
}

func (r *Runner) Stop() {
	ctx := r.cron.Stop()
	select {
	case <-ctx.Done():
	case <-time.After(5 * time.Second):
	}
}
