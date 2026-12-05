package runner

import (
	"fmt"
	"net/url"
	"strings"
)

// Resolve API-relative capabilities against the API that issued the job.
func (r *Runner) uploadURL(value string) (string, error) {
	target, err := url.Parse(value)
	if err != nil {
		return "", fmt.Errorf("invalid upload URL")
	}

	if target.IsAbs() {
		if target.Scheme != "http" && target.Scheme != "https" {
			return "", fmt.Errorf("invalid upload URL scheme")
		}
		if target.Hostname() == "" {
			return "", fmt.Errorf("missing upload host")
		}
		return target.String(), nil
	}

	const uploadPath = "/internal/legacy-uploads/"
	if target.Host != "" || target.ForceQuery || target.RawQuery != "" ||
		target.Fragment != "" || target.RawPath != "" || !strings.HasPrefix(target.Path, uploadPath) {
		return "", fmt.Errorf("invalid API upload capability")
	}

	ticket := strings.TrimPrefix(target.Path, uploadPath)
	if ticket == "" || ticket == "." || ticket == ".." || strings.ContainsAny(ticket, "/\\") {
		return "", fmt.Errorf("invalid API upload ticket")
	}

	base, err := url.Parse(r.cfg.WSURL)
	if err != nil || base.Hostname() == "" {
		return "", fmt.Errorf("invalid API WebSocket URL")
	}
	switch base.Scheme {
	case "ws":
		base.Scheme = "http"
	case "wss":
		base.Scheme = "https"
	default:
		return "", fmt.Errorf("invalid API WebSocket scheme")
	}

	const socketPath = "/internal/job-runners/ws"
	if !strings.HasSuffix(base.Path, socketPath) {
		return "", fmt.Errorf("invalid API WebSocket path")
	}

	base.Path = strings.TrimSuffix(base.Path, socketPath) + target.Path
	base.RawPath = ""
	base.RawQuery = ""
	base.ForceQuery = false
	base.Fragment = ""
	return base.String(), nil
}
