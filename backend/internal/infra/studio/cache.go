package infrastudio

import (
	"container/list"
	"sync"
	"time"

	d "thoth/backend/internal/domain/studio"
)

const maxBytes = 16 << 20

type entry struct {
	key     string
	body    d.Content
	size    int
	expires time.Time
}

type Cache struct {
	mu    sync.Mutex
	items map[string]*list.Element
	order list.List
	size  int
}

func NewCache() *Cache { return &Cache{items: make(map[string]*list.Element)} }
func (c *Cache) remove(e *list.Element) {
	v := c.order.Remove(e).(entry)
	delete(c.items, v.key)
	c.size -= v.size
}

func (c *Cache) Get(key string) (d.Content, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e := c.items[key]; e != nil {
		v := e.Value.(entry)
		if time.Now().Before(v.expires) {
			c.order.MoveToFront(e)
			return v.body, true
		}
		c.remove(e)
	}
	return d.Content{}, false
}

func (c *Cache) Put(key string, body d.Content) {
	size := len(key)
	for _, p := range body.Paragraphs {
		size += 32 + len(p.Type) + len(p.Text)
	}
	for _, cue := range body.Cues {
		size += 32 + len(cue.Text)
	}
	if size > maxBytes {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if e := c.items[key]; e != nil {
		c.remove(e)
	}
	for c.order.Len() >= 256 || c.size+size > maxBytes {
		c.remove(c.order.Back())
	}
	c.items[key] = c.order.PushFront(entry{key, body, size, time.Now().Add(24 * time.Hour)})
	c.size += size
}
