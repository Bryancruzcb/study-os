package com.studyos.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;

/** Keep-awake is the one scheduled task, and it registers itself only when it has an address to ask. */
@Configuration
@EnableScheduling
public class SchedulingConfig {
}
