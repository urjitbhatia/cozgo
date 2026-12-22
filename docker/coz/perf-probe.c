/* perf-probe: exit 0 if perf_event_open works the way Coz uses it. */
#include <linux/perf_event.h>
#include <stdio.h>
#include <string.h>
#include <errno.h>
#include <unistd.h>
#include <sys/syscall.h>

int main(void) {
	struct perf_event_attr pe;
	memset(&pe, 0, sizeof pe);
	pe.size = sizeof pe;
	/* Coz samples a per-thread software clock with user call chains. */
	pe.type = PERF_TYPE_SOFTWARE;
	pe.config = PERF_COUNT_SW_TASK_CLOCK;
	pe.sample_period = 1000000;
	pe.sample_type = PERF_SAMPLE_IP | PERF_SAMPLE_CALLCHAIN;
	pe.disabled = 1;
	pe.exclude_kernel = 1;
	pe.exclude_hv = 1;
	pe.exclude_idle = 1;
	long fd = syscall(SYS_perf_event_open, &pe, 0, -1, -1, 0);
	if (fd < 0) {
		fprintf(stderr, "perf_event_open: %s (errno %d)\n", strerror(errno), errno);
		return 1;
	}
	close((int)fd);
	return 0;
}
